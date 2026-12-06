// 撮影した画像を1つのPDFにまとめる（外部ライブラリなし）。
// 画像は画質を落とさないよう、画素(RGB)をそのまま zlib 圧縮して埋め込む（PDF の FlateDecode）。
// background.js から importScripts で読み込む。Service Worker でも動くよう DOM は使わない。

const PdfBuilder = (() => {
  const MAX_PAGE_PT = 14400; // PDF のページ寸法の上限（ポイント）
  const PX_TO_PT = 0.75;     // 96dpi の画素 → 72dpi のポイント

  async function deflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // 画像(PNG など)の Blob → { width, height, data: zlib圧縮したRGB }
  async function encodeImage(blob) {
    const bitmap = await createImageBitmap(blob);
    const { width, height } = bitmap;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    // 透明部分は白にする（PDF の画像はアルファなしで埋め込むため）
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();

    const rgba = ctx.getImageData(0, 0, width, height).data;
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i];
      rgb[j + 1] = rgba[i + 1];
      rgb[j + 2] = rgba[i + 2];
    }
    return { width, height, data: await deflate(rgb) };
  }

  // images: encodeImage の結果の配列（ページ順）→ PDF の Blob
  function build(images) {
    const enc = new TextEncoder();
    const chunks = [];
    const offsets = []; // offsets[objNo] = バイト位置
    let pos = 0;

    const push = (part) => {
      const bytes = typeof part === 'string' ? enc.encode(part) : part;
      chunks.push(bytes);
      pos += bytes.length;
    };
    const beginObj = (no) => {
      offsets[no] = pos;
      push(`${no} 0 obj\n`);
    };

    // オブジェクト番号: 1=Catalog, 2=Pages, 以降1ページにつき Page / Contents / Image の3つ
    const pageObjNo = (i) => 3 + i * 3;

    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

    beginObj(1);
    push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    beginObj(2);
    const kids = images.map((_, i) => `${pageObjNo(i)} 0 R`).join(' ');
    push(`<< /Type /Pages /Kids [${kids}] /Count ${images.length} >>\nendobj\n`);

    images.forEach((img, i) => {
      const pageNo = pageObjNo(i);
      const contentNo = pageNo + 1;
      const imageNo = pageNo + 2;

      let w = img.width * PX_TO_PT;
      let h = img.height * PX_TO_PT;
      const shrink = Math.min(1, MAX_PAGE_PT / Math.max(w, h));
      w = +(w * shrink).toFixed(2);
      h = +(h * shrink).toFixed(2);

      beginObj(pageNo);
      push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] ` +
        `/Resources << /XObject << /Im0 ${imageNo} 0 R >> >> /Contents ${contentNo} 0 R >>\nendobj\n`);

      const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
      beginObj(contentNo);
      push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);

      beginObj(imageNo);
      push(`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.data.length} >>\nstream\n`);
      push(img.data);
      push('\nendstream\nendobj\n');
    });

    const objCount = 2 + images.length * 3;
    const xrefPos = pos;
    let xref = `xref\n0 ${objCount + 1}\n0000000000 65535 f \n`;
    for (let no = 1; no <= objCount; no++) {
      xref += `${String(offsets[no]).padStart(10, '0')} 00000 n \n`;
    }
    push(xref);
    push(`trailer\n<< /Size ${objCount + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

    return new Blob(chunks, { type: 'application/pdf' });
  }

  return { encodeImage, build };
})();
