// SPIKE-TRIMMED from simlock e2a48daa src/ports/link/ipc.ts: IpcConnection (lines 30-37) and subscribeListener (lines 260-268) verbatim; the rest of ipc.ts (node:net adapter, ../../shared) dropped.
export interface IpcConnection {
  readonly closed: boolean;
  onData(listener: (chunk: string) => void): () => void;
  onClose(listener: () => void): () => void;
  onError(listener: (error: Error) => void): () => void;
  write(contents: string): Promise<void>;
  close(): Promise<void>;
}

export function subscribeListener<Listener>(
  listeners: Set<Listener>,
  listener: Listener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
