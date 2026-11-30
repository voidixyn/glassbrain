export const shellArg = (s: string) => "'" + s.replace(/'/g, "'\"'\"'") + "'";
