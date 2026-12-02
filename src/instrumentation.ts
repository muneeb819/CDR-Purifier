export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const m = await import("./lib/sources");
    void m.bootSources();
  }
}
