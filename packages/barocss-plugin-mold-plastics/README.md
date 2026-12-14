# `@barocss/plugin-mold-plastics`

Official BaroCSS CAD SPI v3 (`CadPluginV3`) extension package providing:

- **Mold Tooling Split (`@barocss/plugin-mold-plastics/mold`)**: Cavity/core/undercut face classification (`classifyMoldFaces`), parting line extraction (`extractPartingLine`), shut-off & parting surface builder (`buildMoldPartingAndShutOffs`), and full tooling split (`buildMoldToolingSplit`).
- **Plastic Enclosure DFM Suite (`@barocss/plugin-mold-plastics/plastics`)**: Rib networks (`plasticRibNetwork`), screw / heat-set insert bosses (`plasticMountingBoss`), cantilever & annular snap-fits + catches (`plasticSnapFit`, `plasticSnapCatch`), and housing interlock lip/grooves (`plasticLipGroove`).
- **General Draft Engine (`@barocss/plugin-mold-plastics/draft`)**: G1 tangent chain analysis (`analyzeDraftTangentChain`), neutral-plane draft (`draftWallsNeutralPlane`), 3D parting-line / step draft (`draftFromPartingLine`), and fillet-aware pre-filleted wall draft (`draftPreFilletedWalls`).
- **Unified SPI v3 Manifest (`@barocss/plugin-mold-plastics/plugin`)**: `moldPlasticsPlugin` (`id: 'barocss.plugin.mold-plastics'`) ready for `CadPluginHostV3` registration.
