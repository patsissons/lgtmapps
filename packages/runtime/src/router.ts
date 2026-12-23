export type Params = Record<string, string>;

export interface Route<T> {
  /** `/api/todos/[id]` or `/api/files/[...path]`. */
  pattern: string;
  target: T;
}

interface Compiled<T> {
  regex: RegExp;
  names: string[];
  /** Static segments sort before `[param]`, which sorts before `[...rest]`. */
  rank: string;
  target: T;
}

function compile<T>(route: Route<T>): Compiled<T> {
  const names: string[] = [];
  let source = "";
  let rank = "";
  for (const segment of route.pattern.split("/").filter(Boolean)) {
    const rest = /^\[\.\.\.([A-Za-z_]\w*)\]$/.exec(segment);
    const param = /^\[([A-Za-z_]\w*)\]$/.exec(segment);
    if (rest) {
      names.push(rest[1]);
      source += "/(.+)";
      rank += "2";
    } else if (param) {
      names.push(param[1]);
      source += "/([^/]+)";
      rank += "1";
    } else {
      source += `/${segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
      rank += "0";
    }
  }
  return {
    regex: new RegExp(`^${source || "/"}/?$`),
    names,
    rank,
    target: route.target,
  };
}

/** Matches a path against file-based routes; the most specific route wins. */
export function createRouter<T>(routes: readonly Route<T>[]) {
  const compiled = routes
    .map(compile)
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
  return (pathname: string): { target: T; params: Params } | null => {
    for (const route of compiled) {
      const match = route.regex.exec(pathname);
      if (!match) continue;
      const params: Params = {};
      try {
        route.names.forEach(
          (name, i) => (params[name] = decodeURIComponent(match[i + 1])),
        );
      } catch {
        return null;
      }
      return { target: route.target, params };
    }
    return null;
  };
}
