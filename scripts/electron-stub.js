// Just enough of `electron` for tests that load main-process modules under plain Node.
exports.app = { getPath: () => process.env.CASPIAN_TEST_USER_DATA, getAppPath: () => process.cwd(), isPackaged: false }
exports.safeStorage = { isEncryptionAvailable: () => false }
exports.BrowserWindow = { getAllWindows: () => [] }
