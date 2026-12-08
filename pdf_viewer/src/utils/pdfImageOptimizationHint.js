// Inspect compressed, reachable image streams in the already parsed document.
// No decoding, extra PDF read, upload, or modified document is needed.
export async function inspectPdfImageOptimization(doc, pdfLib, sourceBytes) {
  if (!sourceBytes || doc.isEncrypted) return null;
  const {PDFName, PDFDict, PDFRawStream} = pdfLib;
  const name = key => PDFName.of(key);
  const resourcesSeen = new Set(), streamsSeen = new Set(), buckets = new Map();
  let duplicateImages = 0, duplicateBytes = 0, imageObjects = 0, comparedBytes = 0;
  const started = Date.now();
  // A hint is optional. Bound its work even on malformed or adversarial PDFs.
  const checkBudget = () => {
    if (Date.now() - started > 2000 || imageObjects > 10000 || comparedBytes > 512 * 1024 * 1024) {
      throw new Error('Image inspection budget exceeded');
    }
  };
  const visit = async resources => {
    const dict = doc.context.lookup(resources);
    if (!(dict instanceof PDFDict) || resourcesSeen.has(dict)) return;
    resourcesSeen.add(dict);
    const xobjects = dict.lookupMaybe(name('XObject'), PDFDict);
    if (!xobjects) return;
    for (const [, ref] of xobjects.entries()) {
      checkBudget();
      const stream = doc.context.lookup(ref);
      if (!(stream instanceof PDFRawStream) || streamsSeen.has(stream)) continue;
      streamsSeen.add(stream);
      const subtype = stream.dict.get(name('Subtype'))?.toString();
      if (subtype === '/Form') {
        await visit(stream.dict.get(name('Resources')));
        continue;
      }
      if (subtype !== '/Image') continue;
      imageObjects += 1;
      const bytes = stream.getContents();
      if (bytes.length < 65536) continue;
      const params = stream.dict.entries().filter(([key]) => key.toString() !== '/Length')
        .map(([key, value]) => [key.toString(), value.toString()]).sort((a, b) => a[0].localeCompare(b[0]));
      // Sample only selects candidate buckets; exact equality proves duplication.
      let hash = 2166136261;
      for (let i = 0; i < 1024; i++) hash = Math.imul(hash ^ bytes[Math.floor(i * bytes.length / 1024)], 16777619);
      const key = `${bytes.length}:${hash}:${JSON.stringify(params)}`;
      const candidates = buckets.get(key) || [];
      let duplicate = false;
      for (const candidate of candidates) {
        comparedBytes += bytes.length; checkBudget();
        let equal = true;
        for (let i = 0; i < bytes.length; i++) {
          if (bytes[i] !== candidate[i]) { equal = false; break; }
        }
        if (equal) { duplicate = true; break; }
      }
      if (duplicate) { duplicateImages += 1; duplicateBytes += bytes.length; }
      else { candidates.push(bytes); buckets.set(key, candidates); }
      // Fallback main-thread parsing should remain responsive too.
      if (imageObjects % 8 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
  };
  try {
    for (const [, object] of doc.context.enumerateIndirectObjects()) {
      if (object instanceof PDFDict && (object.get(name('FT'))?.toString() === '/Sig' ||
        object.get(name('Type'))?.toString() === '/Sig')) return null;
    }
    for (const page of doc.getPages()) await visit(page.node.Resources());
  } catch { return null; }
  if (duplicateImages < 2 || duplicateBytes < 4 * 1024 * 1024 || duplicateBytes / sourceBytes < 0.1) return null;
  return {duplicateImages, duplicateBytes, imageObjects};
}
