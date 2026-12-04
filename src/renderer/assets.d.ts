// Images imported into the renderer: Vite hands back their URL.
declare module "*.svg" {
    const url: string;
    export default url;
}
