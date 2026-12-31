// No-op stub for `server-only` when running scripts in plain Node.
const Module = require("module");
const original = Module.prototype.require;
Module.prototype.require = function (id) {
  if (id === "server-only") return {};
  return original.apply(this, arguments);
};
