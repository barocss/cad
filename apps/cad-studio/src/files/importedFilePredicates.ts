export const isPointCloudFile = (name: string) => /\.(ply|xyz|csv|pts|e57)$/i.test(name);
export const isImportedFile = (name: string) => /\.(dwg|step|stp|stl|obj|igs|iges|barocad|ply|xyz|csv|pts|e57|kicad_pcb)$/i.test(name);
