/** Caspian's Python backend harness — written into each Python backend's folder as
 *  `_runtime.py` (the model never emits it, same as the Node `_runtime.js`). It speaks
 *  newline-delimited JSON over stdin/stdout:
 *
 *    in : {"id": "...", "fn": "name", "args": ...}
 *    out: {"id": "...", "ok": true, "result": ...}  |  {"id": "...", "ok": false, "error": "..."}
 *
 *  and gives the model's `main.py` the same `caspian.handle()` API the Node backend has.
 *  Anything the user's code `print()`s is redirected to stderr (which Caspian logs), so it
 *  can never corrupt the reply channel. Handlers run on a small thread pool, so one slow
 *  call doesn't block the others; the process exits cleanly when stdin closes. */
export const PYTHON_RUNTIME_TEMPLATE = `# Caspian Python backend runtime shim
# Written into each Python backend's folder at scaffold time. It provides the
# caspian.handle() API for AI-authored backend code and speaks JSON lines on stdin/stdout.
import asyncio
import atexit
import builtins
import inspect
import json
import os
import sys
import socket
import subprocess
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor

# The reply channel is the REAL stdout. Point sys.stdout at stderr so a stray print() in
# user code goes to Caspian's log instead of being mistaken for a reply.
_reply_out = sys.stdout
sys.stdout = sys.stderr
_write_lock = threading.Lock()
_handlers = {}


_children = []


def _stop_children():
    for p in _children:
        try:
            if p.poll() is None:
                if os.name == "nt":
                    # taskkill /T takes the whole tree down (npm/shell wrappers, workers)
                    subprocess.run(["taskkill", "/pid", str(p.pid), "/T", "/F"], capture_output=True)
                else:
                    p.kill()
        except Exception:  # noqa: BLE001 - shutting down; nothing useful to do on failure
            pass


atexit.register(_stop_children)


class _Caspian:
    def spawn(self, args, **kwargs):
        """Start a child process (a server, a CLI, a worker) that is stopped when this backend
        stops. Output goes to Caspian's log, never to the reply channel."""
        kwargs.setdefault("cwd", os.getcwd())
        kwargs.setdefault("stdin", subprocess.DEVNULL)
        kwargs.setdefault("stdout", sys.stderr)
        kwargs.setdefault("stderr", sys.stderr)
        proc = subprocess.Popen(args, **kwargs)
        _children.append(proc)
        return proc

    def free_port(self):
        """A currently-unused TCP port on localhost."""
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            return s.getsockname()[1]

    def wait_for_port(self, port, timeout=30, proc=None):
        """Block until something accepts connections on localhost:port. Raises TimeoutError, or
        RuntimeError if proc (the process you started) exits first."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            if proc is not None and proc.poll() is not None:
                raise RuntimeError("The process exited (code %s) before it started listening." % proc.returncode)
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                    return
            except OSError:
                time.sleep(0.2)
        raise TimeoutError("Nothing started listening on port %s within %ss." % (port, timeout))

    def handle(self, name, fn=None):
        """Register a handler: @caspian.handle('name') or caspian.handle('name', fn)."""

        def register(f):
            if not callable(f):
                raise TypeError('Handler for "%s" must be callable' % name)
            _handlers[name] = f
            return f

        return register(fn) if fn is not None else register


builtins.caspian = _Caspian()


def _send(obj):
    line = json.dumps(obj, default=str)
    with _write_lock:
        _reply_out.write(line + "\\n")
        _reply_out.flush()


async def _await(awaitable):
    return await awaitable


def _run(msg):
    rid = msg.get("id")
    fn = msg.get("fn")
    handler = _handlers.get(fn)
    if handler is None:
        _send({"id": rid, "ok": False, "error": "Unknown function: %s" % fn})
        return
    try:
        try:
            takes_args = len(inspect.signature(handler).parameters) > 0
        except (TypeError, ValueError):
            takes_args = True
        result = handler(msg.get("args")) if takes_args else handler()
        if inspect.isawaitable(result):
            result = asyncio.run(_await(result))
        _send({"id": rid, "ok": True, "result": result})
    except Exception as err:  # noqa: BLE001 - every handler failure is reported, not fatal
        traceback.print_exc()
        _send({"id": rid, "ok": False, "error": str(err) or type(err).__name__})


# Load the backend's own code now that caspian.handle() exists for it to call. A throw here
# (bad syntax, a missing package) crashes this process on startup, which Caspian reports as
# a 'crashed' status with the traceback this prints on stderr.
sys.path.insert(0, os.getcwd())
import main  # noqa: E402,F401

_pool = ThreadPoolExecutor(max_workers=8)
for _line in sys.stdin:
    _line = _line.strip()
    if not _line:
        continue
    try:
        _msg = json.loads(_line)
    except ValueError:
        continue
    _pool.submit(_run, _msg)
_pool.shutdown(wait=True)
`
