// The in-game UI files are imported `with { type: "text" }` so the compiled exe embeds them.
declare module "*/portal.css" {
  const text: string;
  export default text;
}
declare module "*/preview.html" {
  const text: string;
  export default text;
}
declare module "*/portal.js" {
  const text: string;
  export default text;
}
