import { ipcMain } from "electron";

type Handler = Parameters<typeof ipcMain.handle>[1];
type Registration = { early: boolean; handler: Handler };

// Electron does not expose its registered invoke handlers. Keep registration
// identity so an early disposal cannot remove a full backend replacement.
const registrations = new Map<string, Registration>();

export function registerOwnedIpcHandler(
  channel: string,
  handler: Handler,
  early = false,
): () => void {
  const previous = registrations.get(channel);
  if (previous?.early === true) {
    ipcMain.removeHandler(channel);
    registrations.delete(channel);
    try {
      ipcMain.handle(channel, handler);
    } catch (error) {
      ipcMain.handle(channel, previous.handler);
      registrations.set(channel, previous);
      throw error;
    }
  } else {
    ipcMain.handle(channel, handler);
  }
  const registration: Registration = { early, handler };
  registrations.set(channel, registration);
  return () => {
    if (registrations.get(channel) !== registration) return;
    ipcMain.removeHandler(channel);
    registrations.delete(channel);
  };
}
