import type { Edit, NativeEdit, Photo } from './editor';
import type { LookSelection } from './filmCatalog.ts';

export function replaceFilmLook<T extends Edit | NativeEdit>(edit: T, look?: LookSelection): T {
  const result = { ...edit };
  if (look && 'id' in look) result.filmLook = { ...look }; else delete result.filmLook;
  if ('native' in result) {
    if (look && 'sha256' in look) result.cubeLook = { ...look }; else delete result.cubeLook;
  }
  return result;
}

export function sameFilmLook(photo: Photo, look?: LookSelection): boolean {
  const external = look && 'sha256' in look ? look : undefined;
  const builtin = look && 'id' in look ? look : undefined;
  const previous = photo.edit.filmLook;
  const previousCube = photo.engine === 'lightcraft' ? photo.edit.cubeLook : undefined;
  return previousCube?.sha256 === external?.sha256 && previousCube?.name === external?.name
    && previousCube?.strength === external?.strength && previous?.id === builtin?.id && previous?.strength === builtin?.strength;
}
