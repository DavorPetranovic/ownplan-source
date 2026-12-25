/**
 * A tiny PDF writer for tests (vector PDF underlays, Dev Note 29b1670f): one
 * object per page, a Helvetica font, optional image XObjects, and an xref
 * table with real offsets, so pdf.js opens it without repair.
 */

/** One page: its size in points, its content stream, and any images it names (`/ImN Do`). */
export interface MinimalPage {
  widthPt: number;
  heightPt: number;
  content: string;
  /** Gray images, each `[width, height]` pixels (content names them /Im0, /Im1, ...). */
  images?: [number, number][];
  /** More entries for the page dictionary (`/CropBox [...]`, `/Rotate 90`). */
  pageExtra?: string;
  /** More entries for the page's resources (`/Pattern << ... >>`). */
  resourcesExtra?: string;
}

/** Document-level extras: entries for the catalog, and objects numbered 4, 5, ... (before the pages). */
export interface MinimalDoc {
  catalogExtra?: string;
  objects?: string[];
}

export const minimalPdf = (pages: MinimalPage[], doc: MinimalDoc = {}): Uint8Array => {
  // Objects: 1 catalog, 2 pages, 3 font, the extra objects, then per page: page, content, images.
  const objs: string[] = [
    `<< /Type /Catalog /Pages 2 0 R${doc.catalogExtra ? ' ' + doc.catalogExtra : ''} >>`,
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...(doc.objects ?? []),
  ];
  const kids: number[] = [];
  for (const p of pages) {
    const pageNo = objs.length + 1;
    const contentNo = pageNo + 1;
    const imageNos = (p.images ?? []).map((_, i) => contentNo + 1 + i);
    kids.push(pageNo);
    const xobj = imageNos.length ? ` /XObject << ${imageNos.map((n, i) => `/Im${i} ${n} 0 R`).join(' ')} >>` : '';
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.widthPt} ${p.heightPt}]${p.pageExtra ? ' ' + p.pageExtra : ''} /Contents ${contentNo} 0 R /Resources << /Font << /F1 3 0 R >>${xobj}${p.resourcesExtra ? ' ' + p.resourcesExtra : ''} >> >>`,
    );
    objs.push(`<< /Length ${p.content.length} >>\nstream\n${p.content}\nendstream`);
    for (const [w, h] of p.images ?? []) {
      const data = 'A'.repeat(w * h);
      objs.push(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${data.length} >>\nstream\n${data}\nendstream`);
    }
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
};

/**
 * A dense drawing page (the performance case): `rows` × `cols` cells, each a
 * 6-segment zigzag stroke, plus a curve and a filled square every `curveEvery`
 * cells. Returns the content stream; about rows · cols · 6 segments.
 */
export const densePageContent = (widthPt: number, heightPt: number, rows: number, cols: number, curveEvery = 10): string => {
  const lines: string[] = ['0.2 w 0 0 0 RG'];
  const cw = widthPt / cols;
  const ch = heightPt / rows;
  let n = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = (c * cw).toFixed(2);
      const y = (r * ch).toFixed(2);
      const parts = [`${x} ${y} m`];
      for (let k = 1; k <= 6; k++) parts.push(`${(c * cw + (k * cw) / 7).toFixed(2)} ${(r * ch + (k % 2 ? ch * 0.8 : 0)).toFixed(2)} l`);
      lines.push(`${parts.join(' ')} S`);
      if (++n % curveEvery === 0) {
        lines.push(`${x} ${y} m ${x} ${(r * ch + ch).toFixed(2)} ${(c * cw + cw).toFixed(2)} ${(r * ch + ch).toFixed(2)} ${(c * cw + cw).toFixed(2)} ${y} c S`);
        lines.push(`0.5 0.5 0.5 rg ${x} ${y} ${(cw / 4).toFixed(2)} ${(ch / 4).toFixed(2)} re f`);
      }
    }
  }
  return lines.join('\n');
};
