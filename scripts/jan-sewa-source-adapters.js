const crypto = require("node:crypto");

const NTA_ADAPTER_METHOD = "nta-public-notice-archive";
const NTA_ARCHIVE_URL = "https://nta.ac.in/NoticeBoardArchive";
const MAX_ARCHIVE_BYTES = 3 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15000;

const ENTITY_NAMES = {
  amp: "&",
  apos: "'",
  gt: ">",
  ldquo: '"',
  lsquo: "'",
  lt: "<",
  mdash: String.fromCodePoint(0x2014),
  nbsp: " ",
  ndash: String.fromCodePoint(0x2013),
  quot: '"',
  rdquo: '"',
  rsquo: "'"
};

function decodeHtml(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
    if (code[0] === "#") {
      const hexadecimal = code[1].toLowerCase() === "x";
      const point = Number.parseInt(code.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
      if (Number.isInteger(point) && point >= 0 && point <= 0x10ffff) {
        return String.fromCodePoint(point);
      }
      return entity;
    }
    return Object.prototype.hasOwnProperty.call(ENTITY_NAMES, code.toLowerCase())
      ? ENTITY_NAMES[code.toLowerCase()]
      : entity;
  });
}

function textContent(markup) {
  return decodeHtml(markup
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
    .replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function classifyNtaTitle(title) {
  const normalized = title.toLowerCase();
  if (/\banswer[\s-]*keys?\b/.test(normalized)) return "answer-keys";
  if (/\badmit[\s-]*cards?\b/.test(normalized)) return "admit-cards";
  if (/\bresults?\b/.test(normalized)) return "results";
  if (/\b(admission|admissions)\b/.test(normalized)) return "admissions";
  if (/\b(recruitment|vacanc(?:y|ies)|job opening|employment notification)\b/.test(normalized)) {
    return "latest-jobs";
  }
  return null;
}

function normalizedNoticeUrl(value, sourceUrl) {
  let url;
  try {
    url = new URL(decodeHtml(value), sourceUrl);
  } catch {
    throw new Error("NTA archive contains an invalid notice URL.");
  }

  if (url.protocol !== "https:"
    || url.username !== ""
    || url.password !== ""
    || url.origin !== "https://nta.ac.in"
    || !/^\/Download\/Notice\//i.test(url.pathname)
    || !/\.pdf$/i.test(url.pathname)) {
    throw new Error(`NTA archive contains an unsupported notice URL: ${url.href}`);
  }
  url.hash = "";
  return url.href;
}

async function readNtaArchiveBody(response) {
  if (!response.body || typeof response.body.getReader !== "function") {
    throw new Error("NTA archive response did not provide a usable readable body.");
  }

  let reader;
  try {
    reader = response.body.getReader();
  } catch {
    throw new Error("NTA archive response did not provide a usable readable body.");
  }
  if (!reader || typeof reader.read !== "function" || typeof reader.releaseLock !== "function") {
    throw new Error("NTA archive response did not provide a usable readable body.");
  }

  const chunks = [];
  let accumulatedBytes = 0;
  let readError;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        throw new Error("NTA archive response body contained invalid data.");
      }

      const nextByteLength = accumulatedBytes + value.byteLength;
      if (nextByteLength > MAX_ARCHIVE_BYTES) {
        const sizeError = new Error("NTA archive response exceeded the 3 MiB size limit.");
        try {
          await reader.cancel();
        } catch {
          // Preserve the size-limit error if cancellation also fails.
        }
        throw sizeError;
      }

      chunks.push(value);
      accumulatedBytes = nextByteLength;
    }
  } catch (error) {
    readError = error;
  } finally {
    try {
      reader.releaseLock();
    } catch (error) {
      if (!readError) readError = error;
    }
  }

  if (readError) throw readError;
  return Buffer.concat(chunks).toString("utf8");
}

function parseNtaArchive(html, source, discoveredAt) {
  if (typeof html !== "string" || html.length === 0) {
    throw new Error("NTA archive response was empty.");
  }
  const tables = [...html.matchAll(/<table\b([^>]*)>([\s\S]*?)<\/table\s*>/gi)];
  const table = tables.find(([, attributes]) => /\bid\s*=\s*["']tbl["']/i.test(attributes));
  if (!table) throw new Error("Unsupported NTA archive format: notice table #tbl was not found.");

  const tableMarkup = table[2];
  const headerMarkup = tableMarkup.match(/<thead\b[^>]*>([\s\S]*?)<\/thead\s*>/i);
  const headers = headerMarkup
    ? [...headerMarkup[1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th\s*>/gi)]
      .map(([, content]) => textContent(content).toLowerCase())
    : [];
  const titleIndex = headers.findIndex(header => header.includes("notice title"));
  const attachmentIndex = headers.findIndex(header => /attachment|attachement/.test(header));
  if (titleIndex < 0 || attachmentIndex < 0) {
    throw new Error("Unsupported NTA archive format: expected Notice Title and Attachment columns.");
  }

  const body = tableMarkup.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody\s*>/i);
  if (!body) throw new Error("Unsupported NTA archive format: notice table body was not found.");

  const rows = [...body[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)];
  const notices = [];
  let unsupportedCount = 0;

  for (const [, rowMarkup] of rows) {
    const cells = [...rowMarkup.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td\s*>/gi)]
      .map(([, content]) => content);
    if (cells.length <= Math.max(titleIndex, attachmentIndex)) {
      throw new Error("Unsupported NTA archive format: a notice row has missing columns.");
    }

    const title = textContent(cells[titleIndex]);
    const link = cells[attachmentIndex].match(
      /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/i
    );
    if (!title || !link) {
      throw new Error("NTA archive contains a row without a title or direct notice link.");
    }

    const notificationUrl = normalizedNoticeUrl(link[1] || link[2] || link[3], NTA_ARCHIVE_URL);
    const category = classifyNtaTitle(title);
    if (!category) {
      unsupportedCount += 1;
      continue;
    }

    const id = `nta-${crypto.createHash("sha256").update(notificationUrl).digest("hex").slice(0, 20)}`;
    notices.push({
      id,
      category,
      title,
      summary: null,
      department: source.organizationName,
      sourceId: source.id,
      sourceName: source.organizationName,
      officialUrl: source.officialUrl,
      notificationUrl,
      applyUrl: null,
      publishedAt: null,
      startDate: null,
      lastDate: null,
      verificationStatus: "pending",
      verifiedAt: null,
      updatedAt: discoveredAt,
      lifecycleStatus: "active",
      status: "pending"
    });
  }

  return { notices, unsupportedCount, listedCount: rows.length };
}

async function fetchNtaNotices(source, { fetchImpl = globalThis.fetch, discoveredAt }) {
  if (typeof fetchImpl !== "function") throw new Error("A fetch implementation is required.");
  if (source.officialUrl !== "https://nta.ac.in/"
    || source.noticePageUrl !== NTA_ARCHIVE_URL) {
    throw new Error("NTA source registry URLs do not match the reviewed archive.");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(NTA_ARCHIVE_URL, {
      method: "GET",
      redirect: "error",
      signal: controller.signal,
      headers: {
        Accept: "text/html",
        "User-Agent": "APNA-KAAJ notice monitor (https://apnakaaj.in/services/jan-sewa-kendra.html)"
      }
    });
    if (!response.ok) throw new Error(`NTA archive request failed with HTTP ${response.status}.`);
    const contentType = response.headers && response.headers.get("content-type");
    if (contentType && !/text\/html/i.test(contentType)) {
      throw new Error(`NTA archive returned unsupported content type: ${contentType}.`);
    }
    const contentLength = response.headers && Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_ARCHIVE_BYTES) {
      throw new Error("NTA archive response exceeded the 3 MiB size limit.");
    }
    const html = await readNtaArchiveBody(response);
    return parseNtaArchive(html, source, discoveredAt);
  } finally {
    clearTimeout(timeout);
  }
}

const SOURCE_ADAPTERS = {
  nta: {
    method: NTA_ADAPTER_METHOD,
    run: fetchNtaNotices
  }
};

module.exports = {
  NTA_ADAPTER_METHOD,
  NTA_ARCHIVE_URL,
  SOURCE_ADAPTERS,
  classifyNtaTitle,
  fetchNtaNotices,
  parseNtaArchive
};
