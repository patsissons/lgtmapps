// Served at /api/hello. A file under api/ is a route; export a function per
// HTTP method and return an object to send JSON.
export function GET(ctx) {
  return {
    hello: ctx.user?.name ?? "stranger",
    signedIn: ctx.user !== null,
    servedAt: new Date().toISOString(),
    colo: ctx.request.cf?.colo ?? "local",
  };
}
