// Dopame runtime patch for Misskey's backend processes (imported at the top of
// entry.js in both the cluster primary and its worker).
//
// During a window handoff the surviving window's watchdog restarts shared
// Valkey/PostgreSQL; ioredis reconnects, and because Misskey attaches no
// 'error' listener ioredis prints "[ioredis] Unhandled error event" for every
// refused reconnect attempt. Swallow only those unhandled error emissions;
// errors that a caller does listen for are emitted unchanged.
import Redis from "ioredis";

// Belt and braces: ioredis logs unhandled error events through console.error
// directly. Filter those specific lines even if another module instance of
// ioredis is used, so a healthy window handoff does not spam the journal.
if (!console.__dopameQuietIoredis) {
  const originalConsoleError = console.error;
  console.error = function (...args) {
    if (typeof args[0] === "string" && args[0].includes("[ioredis] Unhandled error event")) return;
    return originalConsoleError.apply(this, args);
  };
  try {
    Object.defineProperty(console, "__dopameQuietIoredis", { value: true });
  } catch {}
}

const cls = (Redis && (Redis.default || Redis));
const proto = cls && cls.prototype;
if (proto && !proto.__dopameQuietRedis) {
  const original = proto.silentEmit;
  if (typeof original === "function") {
    proto.silentEmit = function (eventName, ...rest) {
      if (eventName === "error" && this.listeners(eventName).length === 0) {
        return false;
      }
      return original.apply(this, [eventName, ...rest]);
    };
  }
  try {
    Object.defineProperty(proto, "__dopameQuietRedis", { value: true });
  } catch {}
}
