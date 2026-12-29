// Figure: a local photo finishing bench, not a running image editor.
// A sheet travels through a shared processing bed; PC and phone are two control stations.
// Parts: chassis, four feet, six service-cover screws, rear electronics rail,
// two conveyor rails, eleven transport pads, two stops, archive tray and three originals,
// scanner feet/pillars/head/sensor, DCP cartridge/slot/retainer, processing enclosure,
// processor lid/vents/preset cartridge, frame press feet/pillars/beam/four guides,
// printer body/lid/output tray, monitor pedestal/stem/bezel/screen/controls,
// phone dock/stop/body/glass, three status inserts, moving photo carrier and its print.
export function drawPhotoLab(k, width, model) {
  const height = width < 460 ? Math.round(width * 0.72) : Math.round(width * 0.57);
  const base = { x: -232, y: -70, w: 464, d: 174, r: 8 };
  const P = k.fitProjection([
    ...k.boxCorners(base, -16, 0), [-195, -58, 104], [-90, -58, 104], [174, -58, 95],
  ], width, height, { pad: width < 460 ? 6 : 14, azimuth: 64, elevation: 35 });
  const pieces = [];
  let partCount = 0;
  const add = (name, plan, z, h, zone = 'base', extra = '') => {
    partCount++;
    const mid = [plan.x + plan.w / 2, plan.y + plan.d / 2, z + h / 2];
    const svg = k.solidSvg(k.slabOf(plan, z, h, P, 5, Math.min(0.7, h / 3)), { tone: 'mid', crease: 'faint' });
    pieces.push({ name, depth: k.depthOf(mid, P), svg: `<g data-zone="${zone}" class="part ${extra}" data-part="${name}">${svg}</g>` });
  };
  const plan = (x, y, w, d, r = 1.5) => ({ x, y, w, d, r });
  const dot = (name, x, y, z) => {
    pieces.push({ depth: k.depthOf([x, y, z], P) + 0.02, svg: k.dotsSvg([k.iso([x, y, z], P)], { size: 1, tone: 'hi' }) });
  };
  // Every solid is supported by a base, a tray, a pillar or a dock.
  for (const [x, y] of [[-216, -54], [200, -54], [-216, 80], [200, 80]]) add('foot', plan(x, y, 16, 16, 3), -16, 6);
  add('chassis', base, -10, 10);
  add('electronics-rail', plan(-221, -62, 442, 12, 2), 0, 5, 'core');
  for (const x of [-218, -100, 18, 136, 218]) dot('service-screw', x, 95, 0.3);
  for (const y of [7, 62]) add('transport-rail', plan(-216, y, 432, 5), 0, 5, 'files');
  for (let i = 0; i < 11; i++) add('transport-pad', plan(-207 + i * 39, 16, 31, 40), 0, 2, 'files');
  for (const x of [-221, 216]) add('transport-stop', plan(x, 5, 5, 64), 0, 8, 'files');

  add('archive-tray', plan(-222, -42, 54, 42), 0, 4, 'input');
  for (let i = 0; i < 3; i++) add('preserved-original', plan(-217 + i, -37 + i, 43, 30, 0.8), 4 + i, 1, 'input', 'original');

  // Open sensor gantry: the image carrier can pass below the scan head.
  for (const y of [4, 64]) {
    add('scanner-pillar', plan(-153, y, 7, 8), 0, 35, 'decode');
  }
  add('scanner-head', plan(-157, 4, 16, 68), 35, 8, 'decode');
  add('scanner-sensor', plan(-154, 12, 10, 52), 33, 2, 'decode', 'insert');

  add('dcp-slot', plan(-111, -27, 32, 25), 0, 7, 'dcp');
  add('dcp-cartridge', plan(-108, -24, 26, 19), 7, 23, 'dcp', 'cartridge');
  add('dcp-retainer', plan(-110, -23, 30, 3), 30, 3, 'dcp');
  add('profile-contact-bed', plan(-111, 10, 32, 53), 2, 2, 'dcp');

  add('processor-body', plan(-57, -40, 84, 42, 3), 0, 27, 'grade');
  add('processor-lid', plan(-58, -41, 86, 44, 3), 27, 3, 'grade');
  for (let i = 0; i < 4; i++) add('cooling-fin', plan(-49 + i * 17, -34, 8, 27, 0.5), 30, 1, 'grade');
  add('xmp-preset-cartridge', plan(-46, -24, 20, 13, 0.8), 31, 7, 'grade', 'cartridge');
  add('grading-window', plan(-54, 13, 78, 47, 2), 2, 2, 'grade', 'insert');

  for (const x of [65, 122]) for (const y of [4, 63]) add('frame-press-pillar', plan(x, y, 6, 7), 0, 35, 'frame');
  for (const y of [4, 63]) add('frame-press-crossbar', plan(65, y, 63, 7), 35, 5, 'frame');
  add('frame-guide-left', plan(68, 12, 3, 49), 2, 3, 'frame');
  add('frame-guide-right', plan(121, 12, 3, 49), 2, 3, 'frame');
  add('frame-guide-top', plan(71, 12, 50, 3), 2, 3, 'frame');
  add('frame-guide-bottom', plan(71, 58, 50, 3), 2, 3, 'frame');

  add('printer-body', plan(163, -40, 56, 43, 3), 0, 24, 'save');
  add('printer-lid', plan(162, -41, 58, 45, 3), 24, 3, 'save');
  add('printer-slot', plan(169, -4, 44, 4, 0.5), 10, 2, 'save', 'insert');
  add('output-tray', plan(165, 12, 56, 48), 2, 2, 'save');

  // Both operator stations sit on the same electronics rail.
  add('monitor-foot', plan(-195, -57, 62, 16, 3), 5, 4, 'pc');
  add('monitor-stem', plan(-169, -54, 9, 9), 9, 37, 'pc');
  add('monitor-bezel', plan(-211, -59, 98, 8, 4), 46, 60, 'pc');
  const screenPts = [[-204, -50.7, 52], [-120, -50.7, 52], [-120, -50.7, 99], [-204, -50.7, 99]];
  const screenPath = k.pathOf(screenPts.map(p => k.iso(p, P)), true);
  const monitorPhoto = [[-195, -50.3, 59], [-141, -50.3, 59], [-141, -50.3, 93], [-195, -50.3, 93]];
  pieces.push({ depth: k.depthOf([-162, -50.3, 76], P) + 0.2, svg: `<g data-zone="pc" class="part screen"><path class="screen-glass" d="${screenPath}"/><path class="picture-sky" d="${k.pathOf(monitorPhoto.map(p => k.iso(p, P)), true)}"/>${[-135, -130, -125].map(x => `<path class="screen-control" d="${k.segment([x, -50.2, 61], [x, -50.2, 91], P)}"/>`).join('')}</g>` });

  add('phone-dock', plan(117, -58, 54, 19, 3), 5, 6, 'android');
  add('phone-backstop', plan(127, -57, 34, 6, 2), 11, 12, 'android');
  add('phone-body', plan(125, -50, 38, 7, 5), 11, 76, 'android');
  const phonePoints = [[129, -42.7, 17], [159, -42.7, 17], [159, -42.7, 81], [129, -42.7, 81]];
  pieces.push({ depth: k.depthOf([144, -42.7, 48], P) + 0.2, svg: `<g data-zone="android" class="part screen"><path class="screen-glass" d="${k.pathOf(phonePoints.map(p => k.iso(p, P)), true)}"/><path class="picture-sky" d="${k.pathOf([[132,-42.5,39],[156,-42.5,39],[156,-42.5,71],[132,-42.5,71]].map(p => k.iso(p, P)), true)}"/></g>` });

  const positions = { input: -197, decode: -149, dcp: -96, grade: -15, frame: 96, save: 191, overview: 96 };
  const currentX = positions[model.stage] ?? 96;
  // One moving photo is a data packet. Its geometry contains no personal photo data.
  const sheet = plan(-16, 19, 32, 36, 0.6);
  const sheetSvg = k.solidSvg(k.slabOf(sheet, 6, 0.8, P, 3), { tone: 'hi', crease: 'none', className: 'photo-paper' });
  const imagePlan = model.stage === 'save' || model.stage === 'frame' || model.stage === 'overview'
    ? plan(-12, 23, 24, 23, 0.1) : plan(-14, 21, 28, 32, 0.1);
  const imagePath = k.planOutline(imagePlan, 6.85, P, 3);
  const mountain = [[imagePlan.x, imagePlan.y + imagePlan.d, 6.9], [imagePlan.x + imagePlan.w * .4, imagePlan.y + imagePlan.d * .42, 6.9], [imagePlan.x + imagePlan.w * .65, imagePlan.y + imagePlan.d * .7, 6.9], [imagePlan.x + imagePlan.w, imagePlan.y + imagePlan.d * .3, 6.9], [imagePlan.x + imagePlan.w, imagePlan.y + imagePlan.d, 6.9]];
  const token = `<g class="photo-carrier" data-photo-carrier transform="${k.translateAlong(P, [currentX, 0, 0])}">${sheetSvg}<path class="picture-sky" d="${imagePath}"/><path class="picture-land" d="${k.pathOf(mountain.map(p => k.iso(p, P)), true)}"/></g>`;
  pieces.push({ depth: k.depthOf([currentX, 37, 7], P), svg: token });
  // The large supporting floor belongs below every assembly; centre-depth alone
  // cannot order a large floor against its own far-side attachments.
  const layer = p => p.name === 'foot' ? 0 : p.name === 'chassis' ? 1 : 2;
  pieces.sort((a,b) => layer(a) - layer(b) || a.depth - b.depth);
  const svg = `<svg class="lab-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="lab-title lab-desc"><title id="lab-title">PC와 Android가 공유하는 로컬 사진 처리 작업대</title><desc id="lab-desc">화면은 Flutter, 사진 처리는 C++ 공통 코어가 담당합니다. RAW는 LibRaw와 DCP 단계를 거치고 JPEG와 PNG는 이 단계를 건너뜁니다. 보정과 색공간 변환 뒤 프레임을 합성하고 JPEG 또는 PNG로 저장합니다.</desc>${pieces.map(p => p.svg).join('')}</svg>`;
  return { svg, projection: P, partCount, currentX };
}
