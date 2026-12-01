// The collector writes uncompressed PCD with little-endian XYZ coordinates in metres.
const decoder = new TextDecoder('ascii');
export const maxPcdBytes = 64 * 1024 * 1024;

export function parseMappingPcd(bytes, maxPoints = 9000) {
  if (bytes.length > maxPcdBytes) throw Error('点云文件超过 64 MiB。');
  if (!Number.isInteger(maxPoints) || maxPoints < 1) throw Error('无效的预览点数。');
  const header = decoder.decode(bytes.subarray(0, 16384));
  const marker = /^DATA[ \t]+(\w+)[ \t]*\r?\n/im.exec(header);
  if (!marker) throw Error('PCD 文件头缺少 DATA。');
  const start = marker.index + marker[0].length;
  const fields = Object.create(null);
  for (const line of header.slice(0, marker.index).split(/\r?\n/)) {
    const [key, ...values] = line.trim().split(/\s+/);
    fields[key.toUpperCase()] = values;
  }
  const names = fields.FIELDS || [],
    sizes = fields.SIZE?.map(Number),
    types = fields.TYPE;
  const counts = fields.COUNT?.map(Number) ?? names.map(() => 1);
  const total = Number(
    fields.POINTS?.[0] ?? Number(fields.WIDTH?.[0]) * Number(fields.HEIGHT?.[0]),
  );
  if (
    !Number.isSafeInteger(total) ||
    total < 1 ||
    !names.length ||
    new Set(names).size !== names.length ||
    sizes?.length !== names.length ||
    types?.length !== names.length ||
    counts.length !== names.length
  ) {
    throw Error('PCD 点数或字段定义无效。');
  }
  let stride = 0,
    columns = 0;
  const coords = new Map();
  for (let i = 0; i < names.length; i++) {
    if (![1, 2, 4, 8].includes(sizes[i]) || !Number.isSafeInteger(counts[i]) || counts[i] < 1) {
      throw Error('PCD 字段的字节数或数量无效。');
    }
    if (['x', 'y', 'z'].includes(names[i])) {
      if (types[i] !== 'F' || ![4, 8].includes(sizes[i]) || counts[i] !== 1) {
        throw Error('PCD 的 XYZ 坐标需要使用单个浮点数。');
      }
      coords.set(names[i], { offset: stride, column: columns, size: sizes[i] });
    }
    stride += sizes[i] * counts[i];
    columns += counts[i];
  }
  if (coords.size !== 3) throw Error('PCD 文件需要包含 x、y、z 坐标。');
  const axes = ['x', 'y', 'z'].map((name) => coords.get(name));
  const points = [],
    step = Math.max(1, Math.ceil(total / maxPoints));
  function append(xyz) {
    if (xyz.every(Number.isFinite)) points.push(xyz);
  }
  const format = marker[1].toLowerCase();
  if (format === 'binary') {
    if (total * stride !== bytes.length - start) throw Error('PCD 二进制长度与声明点数不符。');
    const view = new DataView(bytes.buffer, bytes.byteOffset + start, bytes.length - start);
    for (let row = 0; row < total; row += step) {
      append(
        axes.map((axis) =>
          axis.size === 4
            ? view.getFloat32(row * stride + axis.offset, true)
            : view.getFloat64(row * stride + axis.offset, true),
        ),
      );
    }
  } else if (format === 'ascii') {
    const body = decoder.decode(bytes.subarray(start));
    let row = 0;
    for (const match of body.matchAll(/[^\r\n]+/g)) {
      const line = match[0].trim();
      if (!line || line.startsWith('#')) continue;
      if (row % step === 0) {
        const values = line.split(/\s+/);
        if (values.length !== columns) throw Error('PCD 行内字段数量不完整。');
        append(axes.map((axis) => Number(values[axis.column])));
      }
      row++;
    }
    if (row !== total) throw Error('PCD 文本行数与声明点数不符。');
  } else throw Error('支持 ASCII 或未压缩 binary PCD。');
  if (!points.length) throw Error('PCD 里没有可显示的有限坐标。');
  return { totalPoints: total, points };
}
