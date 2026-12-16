// Dopame adapter: requests arriving over the runtime's Unix socket have no
// remote address. Misskey stores request.ip in NOT NULL sign-in history and
// hashes it for rate limiting; mark such connections as 127.0.0.1 before any
// request handler sees them.
import http from "node:http";

const originalEmit = http.Server.prototype.emit;
if (!http.Server.prototype.__dopameClientAddress) {
  http.Server.prototype.emit = function (event, ...args) {
    if (event === "request" || event === "upgrade") {
      const req = args[0];
      const socket = req && req.socket;
      if (socket && socket.remoteAddress == null) {
        try {
          Object.defineProperty(socket, "remoteAddress", { configurable: true, enumerable: true, value: "127.0.0.1" });
          Object.defineProperty(socket, "remoteFamily", { configurable: true, enumerable: true, value: "IPv4" });
        } catch {}
      }
    }
    return originalEmit.apply(this, [event, ...args]);
  };
  Object.defineProperty(http.Server.prototype, "__dopameClientAddress", { value: true });
}
