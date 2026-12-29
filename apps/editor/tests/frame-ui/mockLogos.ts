// Geometry fixtures only. No manufacturer artwork is distributed or downloaded.
import { replaceBrands } from '../../src/frame-ui/brandCatalog.ts';

replaceBrands([
  { id: 'canon', label: 'Canon', url: 'mock:/canon.svg', width: 118, height: 25, monochrome: true, neutralMonochrome: false },
  { id: 'nikon', label: 'Nikon', url: 'mock:/nikon.svg', width: 400, height: 400, monochrome: false, neutralMonochrome: false },
  { id: 'sony', label: 'SONY', url: 'mock:/sony.svg', width: 100, height: 18, monochrome: true, neutralMonochrome: true },
  { id: 'fujifilm', label: 'FUJIFILM', url: 'mock:/fujifilm.svg', width: 195.28, height: 32.5, monochrome: false, neutralMonochrome: false },
  { id: 'leica', label: 'Leica', url: 'mock:/leica.svg', width: 200, height: 200, monochrome: false, neutralMonochrome: false },
  { id: 'hasselblad', label: 'Hasselblad', url: 'mock:/hasselblad.svg', width: 118, height: 9, monochrome: true, neutralMonochrome: true },
  { id: 'ricoh', label: 'RICOH', url: 'mock:/ricoh.svg', width: 146, height: 51, monochrome: false, neutralMonochrome: false },
  { id: 'pentax', label: 'PENTAX', url: 'mock:/pentax.svg', width: 125, height: 24, monochrome: true, neutralMonochrome: true },
  { id: 'panasonic', label: 'Panasonic', url: 'mock:/panasonic.svg', width: 183, height: 28, monochrome: true, neutralMonochrome: true },
  { id: 'lumix', label: 'LUMIX', url: 'mock:/lumix.svg', width: 500, height: 114, monochrome: true, neutralMonochrome: true },
  { id: 'om-system', label: 'OM SYSTEM', url: 'mock:/om-system.svg', width: 186, height: 23, monochrome: true, neutralMonochrome: true },
  { id: 'olympus', label: 'OLYMPUS', url: 'mock:/olympus.png', width: 1470, height: 282, monochrome: false, neutralMonochrome: false },
  { id: 'sigma', label: 'SIGMA', url: 'mock:/sigma.svg', width: 86, height: 21, monochrome: true, neutralMonochrome: true },
]);
