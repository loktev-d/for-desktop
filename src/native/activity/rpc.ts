import fs from "node:fs";
import net from "node:net";
import path from "node:path";

/**
 * zz: a minimal Discord RPC server on the discord-ipc-N pipe
 *
 * Games with Rich Presence look for a running Discord there and send their
 * activity (SET_ACTIVITY). We answer like Discord does, just enough for the
 * Discord SDKs to be happy, and hand the activity over.
 *
 * Frame: int32le opcode, int32le length, JSON. Opcodes: 0 handshake,
 * 1 frame, 2 close, 3 ping, 4 pong.
 */

export interface RpcActivity {
  details?: string;
  state?: string;
  timestamps?: { start?: number; end?: number };
  assets?: {
    large_image?: string;
    large_text?: string;
    small_image?: string;
    small_text?: string;
  };
}

export interface RpcCallbacks {
  /** A game set (or with null cleared) its activity */
  onActivity(
    socketId: number,
    clientId: string,
    activity: RpcActivity | null,
    pid?: number,
  ): void;
  /** The game disconnected */
  onClose(socketId: number): void;
}

const enum Op {
  Handshake = 0,
  Frame = 1,
  Close = 2,
  Ping = 3,
  Pong = 4,
}

// what Discord answers on a handshake; the user is a placeholder
const READY = {
  v: 1,
  config: {
    cdn_host: "cdn.discordapp.com",
    api_endpoint: "//discord.com/api",
    environment: "production",
  },
  user: {
    id: "1045800378228281345",
    username: "stoyak",
    discriminator: "0",
    global_name: "Stoyak",
    avatar: null,
    avatar_decoration_data: null,
    bot: false,
    flags: 0,
    premium_type: 0,
  },
};

function encode(op: Op, data: unknown) {
  const json = Buffer.from(JSON.stringify(data));
  const header = Buffer.alloc(8);
  header.writeInt32LE(op, 0);
  header.writeInt32LE(json.length, 4);
  return Buffer.concat([header, json]);
}

function pipePath(i: number) {
  if (process.platform === "win32") return `\\\\?\\pipe\\discord-ipc-${i}`;
  const dir =
    process.env.XDG_RUNTIME_DIR ||
    process.env.TMPDIR ||
    process.env.TMP ||
    process.env.TEMP ||
    "/tmp";
  return path.join(dir, `discord-ipc-${i}`);
}

/**
 * Whether a pipe is already served (a real Discord, another client)
 */
function isTaken(socketPath: string) {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect(socketPath);
    socket.once("connect", () => {
      socket.end();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function listen(server: net.Server) {
  for (let i = 0; i < 10; i++) {
    const socketPath = pipePath(i);
    if (await isTaken(socketPath)) continue;
    // a stale socket file of a crashed client
    if (process.platform !== "win32") fs.rmSync(socketPath, { force: true });

    const ok = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(socketPath, () => resolve(true));
    });
    if (ok) return socketPath;
  }
}

export function createRpcServer(callbacks: RpcCallbacks) {
  let nextId = 1;
  const sockets = new Set<net.Socket>();

  const server = net.createServer((socket) => {
    const id = nextId++;
    let clientId: string | undefined;
    let buffer = Buffer.alloc(0);
    sockets.add(socket);

    const send = (op: Op, data: unknown) => {
      if (!socket.destroyed) socket.write(encode(op, data));
    };

    const close = (code: number, message: string) => {
      send(Op.Close, { code, message });
      socket.end();
    };

    function handle(op: Op, data: Record<string, unknown>) {
      switch (op) {
        case Op.Handshake: {
          if (data.v !== 1 || typeof data.client_id !== "string") {
            return close(4000, "Invalid handshake");
          }
          clientId = data.client_id;
          return send(Op.Frame, {
            cmd: "DISPATCH",
            evt: "READY",
            data: READY,
            nonce: null,
          });
        }
        case Op.Ping:
          return send(Op.Pong, data);
        case Op.Close:
          return socket.end();
        case Op.Frame: {
          if (!clientId) return close(4000, "Not handshaken");
          const args = (data.args ?? {}) as {
            pid?: number;
            activity?: RpcActivity | null;
          };

          if (data.cmd === "SET_ACTIVITY") {
            callbacks.onActivity(id, clientId, args.activity ?? null, args.pid);
            return send(Op.Frame, {
              cmd: "SET_ACTIVITY",
              data: args.activity ?? null,
              evt: null,
              nonce: data.nonce,
            });
          }

          // SUBSCRIBE and the rest: accept and do nothing
          return send(Op.Frame, {
            cmd: data.cmd,
            data: null,
            evt: null,
            nonce: data.nonce,
          });
        }
      }
    }

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 8) {
        const op = buffer.readInt32LE(0);
        const length = buffer.readInt32LE(4);
        // nobody sends megabytes of presence
        if (length < 0 || length > 1 << 20) return socket.destroy();
        if (buffer.length < 8 + length) return;

        const body = buffer.subarray(8, 8 + length).toString();
        buffer = buffer.subarray(8 + length);
        try {
          handle(op, JSON.parse(body));
        } catch {
          return close(4000, "Invalid payload");
        }
      }
    });

    socket.on("error", () => {});
    socket.on("close", () => {
      sockets.delete(socket);
      callbacks.onClose(id);
    });
  });

  let closed = false;
  const ready = listen(server).then((socketPath) => {
    if (closed) server.close();
    else if (socketPath) console.info(`[activity] RPC on ${socketPath}`);
    else console.warn("[activity] every discord-ipc pipe is taken");
    return socketPath;
  });

  return {
    ready,
    close() {
      closed = true;
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
