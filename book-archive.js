(() => {
  const BOOK_PATH = "book.json";
  const WORKFLOW_PATH = "bookmaker-workflow.json";
  const MAX_WORKFLOW_BYTES = 8 * 1024 ** 2;
  const MAX_FILES = 4096;
  const MAX_BOOK_BYTES = 32 * 1024 ** 2;
  const MAX_ARCHIVE_BYTES = 512 * 1024 ** 2;
  const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
  const imagePath = (path) => /^images\/[^/\\:\x00-\x1f]+\.(webp|png)$/i.exec(path);
  const WEBP_QUALITY = 0.85;

  window.bookArchive = { create, open, pack, reservedImagePaths, uniqueWebpName, encodeWebp, imageToWebp };

  function encodeWebp(surface, quality = WEBP_QUALITY) {
    if (!surface?.width || !surface.height) return Promise.reject(new Error("The image has no pixels to save."));
    if (!Number.isFinite(quality) || quality < 0 || quality > 1) return Promise.reject(new Error("The WebP quality must be between 0 and 1."));
    return new Promise((resolve, reject) => {
      surface.toBlob((blob) => {
        if (blob?.type === "image/webp") resolve(blob);
        else reject(new Error("This browser could not encode WebP at the selected dimensions."));
      }, "image/webp", quality);
    });
  }

  async function imageToWebp(source, quality = WEBP_QUALITY) {
    let objectUrl = "";
    const image = new Image();
    try {
      if (source instanceof Blob) {
        objectUrl = URL.createObjectURL(source);
        source = objectUrl;
      }
      if (typeof source !== "string" || !source) throw new Error("The image has no readable source.");
      const url = new URL(source, document.baseURI);
      if (["http:", "https:"].includes(url.protocol) && url.origin !== location.origin) image.crossOrigin = "anonymous";
      image.src = url.href;
      await image.decode();
      if (!image.naturalWidth || !image.naturalHeight) throw new Error("The image has no pixels to save.");
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser could not prepare the image for conversion.");
      context.drawImage(image, 0, 0);
      try { return await encodeWebp(canvas, quality); }
      finally { canvas.width = canvas.height = 0; }
    } finally {
      image.removeAttribute("src");
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }

  function uniqueWebpName(value, taken) {
    const normalized = value.normalize("NFKC").trim().replace(/\.(?:png|jpe?g|webp|gif|svg|bmp|tiff?|avif|heic|heif|ico)$/i, "")
      .toLowerCase().replace(/[^\p{L}\p{N}\p{M}_-]+/gu, "-").replace(/^[-_]+|[-_]+$/g, "");
    const base = [...normalized].slice(0, 80).join("");
    if (!/[\p{L}\p{N}]/u.test(base)) return "";
    const stem = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base) ? `image-${base}` : base;
    let fileName = `${stem}.webp`;
    for (let suffix = 2; taken.has(fileName); suffix += 1) fileName = `${stem}-${suffix}.webp`;
    return fileName;
  }

  function reservedImagePaths(assets) {
    const root = new URL("https://book.invalid/package/");
    const paths = new Set();
    for (const { src } of assets) {
      try {
        const url = new URL(src, root);
        if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) continue;
        const path = decodeURIComponent(url.pathname.slice(root.pathname.length));
        if (imagePath(path)) paths.add(path.toLowerCase());
      } catch {
        // A malformed source is still available to the normal image-link checker.
      }
    }
    return paths;
  }

  async function create(book, recoveryForBlock, bundledFiles = new Map()) {
    const { output, files } = prepareBook(book, recoveryForBlock, bundledFiles);
    return { blob: await pack(output, files), imageCount: files.size };
  }

  async function pack(book, files, workflow) {
    const json = JSON.stringify(book, null, 2);
    const bookSize = new Blob([json]).size;
    if (bookSize > MAX_BOOK_BYTES) throw new Error("The book JSON exceeds 32 MiB.");
    const sidecar = workflow ? JSON.stringify(workflow) : "";
    const sidecarSize = new Blob([sidecar]).size;
    if (sidecarSize > MAX_WORKFLOW_BYTES) throw new Error("The prepared source map exceeds 8 MiB.");
    const imageSize = [...files.values()].reduce((size, file) => size + file.size, 0);
    if (bookSize + imageSize + sidecarSize > MAX_ARCHIVE_BYTES || files.size + 1 + Number(Boolean(sidecar)) > MAX_FILES) {
      throw new Error("The book exceeds the Reader’s ZIP size or file count limit.");
    }

    const zip = new JSZip();
    const options = { date: new Date(Date.UTC(2000, 0, 1)), createFolders: false };
    zip.file(BOOK_PATH, json, { ...options, compression: "DEFLATE" });
    if (sidecar) zip.file(WORKFLOW_PATH, sidecar, { ...options, compression: "DEFLATE" });
    for (const [path, file] of files) {
      if (!imagePath(path)) throw new Error("Invalid bundled image path.");
      zip.file(path, new Uint8Array(await file.arrayBuffer()), { ...options, compression: "STORE" });
    }
    const blob = await zip.generateAsync({ type: "blob" });
    if (blob.size > MAX_ARCHIVE_BYTES) throw new Error("The finished ZIP exceeds 512 MiB.");
    return blob;
  }

  function prepareBook(book, recoveryForBlock, bundledFiles) {
    const originals = new Map(book.assets.map((asset) => [asset.id, asset]));
    const reservedPaths = reservedImagePaths(book.assets);
    const usedIds = new Set(originals.keys());
    const replacedIds = new Set();
    const referencedIds = new Set();
    const recovered = [];
    const files = new Map();
    const entries = book.entries.map((entry) => ({
      ...entry,
      blocks: entry.blocks.map((block) => {
        if (block.type !== "image") return block;
        const recovery = recoveryForBlock(block);
        if (!recovery) {
          referencedIds.add(block.assetId);
          const path = originals.get(block.assetId)?.src;
          if (bundledFiles.has(path)) files.set(path, bundledFiles.get(path));
          return block;
        }
        const original = originals.get(block.assetId);
        if (!original) throw new Error("A recovered image has no original asset record.");
        const name = recovery.fileName;
        const extension = imagePath(`images/${name}`)?.[1].toLowerCase();
        if (!extension || recovery.blob.type !== `image/${extension}`) throw new Error("A replacement image's file type does not match its filename.");
        const basePath = `images/${name.slice(0, -extension.length - 1)}`;
        let src = `images/${name}`;
        for (let suffix = 2; reservedPaths.has(src.toLowerCase()); suffix += 1) src = `${basePath}-${suffix}.${extension}`;
        reservedPaths.add(src.toLowerCase());

        const baseId = `${original.id}-recovered`;
        let id = baseId;
        for (let suffix = 2; usedIds.has(id); suffix += 1) id = `${baseId}-${suffix}`;
        usedIds.add(id);

        replacedIds.add(original.id);
        recovered.push({ ...original, id, src, alt: recovery.caption });
        files.set(src, recovery.blob);
        return { ...block, assetId: id, ...(block.caption !== undefined && { caption: recovery.caption }) };
      })
    }));
    const assets = book.assets.filter(({ id }) => !replacedIds.has(id) || referencedIds.has(id));
    return { output: { ...book, entries, assets: [...assets, ...recovered] }, files };
  }

  async function open(file, validateBook, signal, { prepared = false } = {}) {
    if (file.size > MAX_ARCHIVE_BYTES) throw new Error("The ZIP exceeds the 512 MiB size limit.");
    signal.throwIfAborted();
    const zip = await JSZip.loadAsync(new Uint8Array(await file.arrayBuffer()));
    signal.throwIfAborted();
    if (Object.keys(zip.files).length > MAX_FILES) throw new Error("The ZIP contains too many files.");
    const bookFile = zip.file(BOOK_PATH);
    if (bookFile?.unsafeOriginalName !== BOOK_PATH) throw new Error("The ZIP must contain book.json at its top level.");

    const json = await readEntry(bookFile, MAX_BOOK_BYTES, signal);
    const bookPackage = JSON.parse(await json.text());
    validateBook(bookPackage);

    const images = new Map();
    let remaining = MAX_ARCHIVE_BYTES - json.size;
    let manifest;
    if (prepared) {
      const member = zip.file(WORKFLOW_PATH);
      if (member?.unsafeOriginalName !== WORKFLOW_PATH) {
        throw new Error("This ZIP is missing bookmaker-workflow.json. Choose the ZIP made by the preparation command’s pack step; regular Bookmaker/Reader exports and older ZIPs must be prepared again.");
      }
      const payload = await readEntry(member, Math.min(remaining, MAX_WORKFLOW_BYTES), signal);
      remaining -= payload.size;
      manifest = JSON.parse(await payload.text());
    }
    const paths = new Set(bookPackage.assets.map(({ src }) => src).filter(imagePath));
    for (const path of paths) {
      const member = zip.file(path);
      if (!member) throw new Error(`The ZIP is missing ${path}.`);
      if (member.unsafeOriginalName !== path) throw new Error(`Invalid path for ${path}.`);
      const extension = imagePath(path)[1].toLowerCase();
      const image = await readEntry(member, remaining, signal, `image/${extension}`);
      const prefix = new Uint8Array(await image.slice(0, 12).arrayBuffer());
      const validSignature = extension === "png" ? PNG_SIGNATURE.every((byte, index) => prefix[index] === byte)
        : String.fromCharCode(...prefix.slice(0, 4)) === "RIFF" && String.fromCharCode(...prefix.slice(8)) === "WEBP";
      if (!validSignature) throw new Error(`Invalid ${extension.toUpperCase()} file at ${path}.`);
      remaining -= image.size;
      images.set(path, image);
    }
    return { bookPackage, images, manifest };
  }

  function readEntry(entry, maxBytes, signal, type) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let finished = false;
      const stream = entry.internalStream("uint8array");
      const cancel = () => fail(signal.reason);
      function fail(error) {
        if (finished) return;
        finished = true;
        stream.pause();
        chunks.length = 0;
        signal.removeEventListener("abort", cancel);
        reject(error);
      }
      signal.addEventListener("abort", cancel, { once: true });
      stream.on("data", (chunk) => {
        if (finished) return;
        size += chunk.length;
        if (size > maxBytes) fail(new Error(`The expanded ZIP exceeds the size limit while reading ${entry.name}.`));
        else chunks.push(chunk);
      }).on("error", fail).on("end", () => {
        if (finished) return;
        finished = true;
        signal.removeEventListener("abort", cancel);
        resolve(new Blob(chunks, { type }));
      }).resume();
    });
  }
})();
