import { DrawerShell } from "./DrawerHeader";
import { GitBackupSection } from "./GitBackupSection";

interface BackupsPanelProps {
  /** Opens the import window (chats, skills and context from other AI tools). */
  onImport: () => void;
  onClose?: () => void;
}

/** Bringing chats, skills and context in from other AI tools — lives at the top of Backups
 *  (moved off the right rail). */
function ImportSection({ onImport }: { onImport: () => void }): JSX.Element {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      }}
    >
      <div>
        <div style={{ fontSize: 13, fontWeight: 500 }}>
          Import chats & skills
        </div>
        <div style={{ fontSize: 12, color: "var(--text-faint)", marginTop: 2 }}>
          Bring in chats, skills and context from other AI tools.
        </div>
      </div>
      <button
        className="btn btn-ghost"
        style={{ flexShrink: 0 }}
        onClick={onImport}
      >
        Import…
      </button>
    </div>
  );
}

/** Right-sidebar Backups drawer: importing, and backups into the user's own git repository. */
export function BackupsPanel({ onImport, onClose }: BackupsPanelProps): JSX.Element {
  return (
    <DrawerShell icon="archive" title="Backups" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <ImportSection onImport={onImport} />
        <GitBackupSection />
      </div>
    </DrawerShell>
  );
}
