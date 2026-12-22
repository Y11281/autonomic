/** Resolve a public/ path against Vite's relative base. */
export function asset(path: string): string {
  return `${import.meta.env.BASE_URL}${path}`;
}
