export const isPointCloudFile = (name: string) => /\.(ply|xyz|csv|pts|e57)$/i.test(name);
export const isImportedFile = (name: string) => /\.(dxf|dwg|step|stp|stl|obj|igs|iges|barocad|ply|xyz|csv|pts|e57|kicad_pcb)$/i.test(name);
export const isCadOpenableFile = (name: string) =>
  isImportedFile(name) || /\.(bcad|json|bcad-task|bcad-run|bcad-candidate)$/i.test(name);
