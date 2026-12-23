export class ConfigError extends Error {
  constructor(message: string) {
    super(`lgtm.json: ${message}`);
    this.name = "ConfigError";
  }
}
