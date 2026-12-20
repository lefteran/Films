(function () {
    'use strict';

    // Precompute standard IEEE 802.3 CRC-32 table for ZIP archive entries
    const CRC_TABLE = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) {
            c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        CRC_TABLE[i] = c >>> 0;
    }

    function crc32(bytes) {
        let crc = 0xFFFFFFFF;
        for (let i = 0; i < bytes.length; i += 1) {
            crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
        }
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    function escapeXml(value) {
        return String(value)
            .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&apos;');
    }

    function columnLetter(index) {
        let n = index + 1;
        let letters = '';
        while (n > 0) {
            const rem = (n - 1) % 26;
            letters = String.fromCharCode(65 + rem) + letters;
            n = Math.floor((n - 1) / 26);
        }
        return letters;
    }

    function buildCellXml(ref, value, styleIndex) {
        if (value === null || value === undefined || value === '') {
            return '';
        }
        if (typeof value === 'number' && Number.isFinite(value)) {
            return `<c r="${ref}" s="${styleIndex}"><v>${value}</v></c>`;
        }
        const escaped = escapeXml(value);
        return `<c r="${ref}" t="inlineStr" s="${styleIndex}"><is><t xml:space="preserve">${escaped}</t></is></c>`;
    }

    function buildWorksheetXml(columns, rows) {
        const lastCol = columnLetter(columns.length - 1);
        const totalRows = rows.length + 1;

        const colsXml = columns
            .map((col, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${col.width}" customWidth="1"/>`)
            .join('');

        const rowChunks = [];

        // Header row (row 1, bold style index 1)
        const headerCells = columns
            .map((col, idx) => buildCellXml(`${columnLetter(idx)}1`, col.header, 1))
            .join('');
        rowChunks.push(`<row r="1" ht="22" customHeight="1">${headerCells}</row>`);

        // Data rows (style index 0)
        for (let r = 0; r < rows.length; r += 1) {
            const rowNum = r + 2;
            const row = rows[r];
            let cells = '';
            for (let c = 0; c < columns.length; c += 1) {
                cells += buildCellXml(`${columnLetter(c)}${rowNum}`, row[c], 0);
            }
            rowChunks.push(`<row r="${rowNum}">${cells}</row>`);
        }

        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            `<dimension ref="A1:${lastCol}${totalRows}"/>` +
            '<sheetViews><sheetView workbookViewId="0">' +
            '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
            '</sheetView></sheetViews>' +
            '<sheetFormatPr defaultRowHeight="18"/>' +
            `<cols>${colsXml}</cols>` +
            `<sheetData>${rowChunks.join('')}</sheetData>` +
            `<autoFilter ref="A1:${lastCol}${totalRows}"/>` +
            '</worksheet>'
        );
    }

    function buildStylesXml() {
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<fonts count="2">' +
            '<font><sz val="11"/><name val="Calibri"/></font>' +
            '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
            '</fonts>' +
            '<fills count="3">' +
            '<fill><patternFill patternType="none"/></fill>' +
            '<fill><patternFill patternType="gray125"/></fill>' +
            '<fill><patternFill patternType="solid"><fgColor rgb="FF1F2937"/><bgColor indexed="64"/></patternFill></fill>' +
            '</fills>' +
            '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
            '<cellXfs count="2">' +
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
            '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
            '</cellXfs>' +
            '</styleSheet>'
        );
    }

    function buildZip(entries) {
        const encoder = new TextEncoder();
        const now = new Date();
        const dosTime = ((now.getHours() & 0x1F) << 11) | ((now.getMinutes() & 0x3F) << 5) | ((now.getSeconds() >> 1) & 0x1F);
        const dosDate = (((Math.max(now.getFullYear(), 1980) - 1980) & 0x7F) << 9) | (((now.getMonth() + 1) & 0x0F) << 5) | (now.getDate() & 0x1F);

        const localParts = [];
        const centralParts = [];
        let offset = 0;

        for (let i = 0; i < entries.length; i += 1) {
            const nameBytes = encoder.encode(entries[i].name);
            const dataBytes = encoder.encode(entries[i].content);
            const crc = crc32(dataBytes);
            const size = dataBytes.length;

            // Local file header (30 bytes + filename)
            const localHeader = new Uint8Array(30 + nameBytes.length);
            const lv = new DataView(localHeader.buffer);
            lv.setUint32(0, 0x04034b50, true); // signature
            lv.setUint16(4, 20, true);         // version needed (2.0)
            lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
            lv.setUint16(8, 0, true);          // compression: STORE
            lv.setUint16(10, dosTime, true);
            lv.setUint16(12, dosDate, true);
            lv.setUint32(14, crc, true);
            lv.setUint32(18, size, true);
            lv.setUint32(22, size, true);
            lv.setUint16(26, nameBytes.length, true);
            lv.setUint16(28, 0, true);
            localHeader.set(nameBytes, 30);

            localParts.push(localHeader, dataBytes);

            // Central directory header (46 bytes + filename)
            const centralHeader = new Uint8Array(46 + nameBytes.length);
            const cv = new DataView(centralHeader.buffer);
            cv.setUint32(0, 0x02014b50, true); // signature
            cv.setUint16(4, 20, true);         // version made by
            cv.setUint16(6, 20, true);         // version needed
            cv.setUint16(8, 0x0800, true);     // UTF-8 filename flag
            cv.setUint16(10, 0, true);         // compression: STORE
            cv.setUint16(12, dosTime, true);
            cv.setUint16(14, dosDate, true);
            cv.setUint32(16, crc, true);
            cv.setUint32(20, size, true);
            cv.setUint32(24, size, true);
            cv.setUint16(28, nameBytes.length, true);
            cv.setUint16(30, 0, true);
            cv.setUint16(32, 0, true);
            cv.setUint16(34, 0, true);
            cv.setUint16(36, 0, true);
            cv.setUint32(38, 0, true);
            cv.setUint32(42, offset, true);    // relative offset of local header
            centralHeader.set(nameBytes, 46);

            centralParts.push(centralHeader);
            offset += localHeader.length + dataBytes.length;
        }

        let centralSize = 0;
        for (let i = 0; i < centralParts.length; i += 1) {
            centralSize += centralParts[i].length;
        }

        // End of central directory record (22 bytes)
        const eocd = new Uint8Array(22);
        const ev = new DataView(eocd.buffer);
        ev.setUint32(0, 0x06054b50, true);
        ev.setUint16(4, 0, true);
        ev.setUint16(6, 0, true);
        ev.setUint16(8, entries.length, true);
        ev.setUint16(10, entries.length, true);
        ev.setUint32(12, centralSize, true);
        ev.setUint32(16, offset, true);
        ev.setUint16(20, 0, true);

        const totalLength = offset + centralSize + eocd.length;
        const output = new Uint8Array(totalLength);
        let pos = 0;
        for (let i = 0; i < localParts.length; i += 1) {
            output.set(localParts[i], pos);
            pos += localParts[i].length;
        }
        for (let i = 0; i < centralParts.length; i += 1) {
            output.set(centralParts[i], pos);
            pos += centralParts[i].length;
        }
        output.set(eocd, pos);

        return output;
    }

    function createMoviesXlsxBytes(movies) {
        const columns = [
            { header: 'List No.', width: 12 },
            { header: 'Title', width: 34 },
            { header: 'Director', width: 24 },
            { header: 'Greek Title', width: 32 },
            { header: 'Actors', width: 42 },
            { header: 'Year', width: 8 },
            { header: 'Duration (min)', width: 15 },
            { header: 'Genres', width: 26 },
            { header: 'Subgenres', width: 28 },
            { header: 'Tags', width: 24 },
            { header: 'IMDb ID', width: 14 },
            { header: 'IMDb URL', width: 38 },
            { header: 'TMDB ID', width: 12 },
            { header: 'Date Added', width: 20 }
        ];

        const sorted = [...movies].sort((a, b) =>
            String(a.shelf_id ?? '').localeCompare(String(b.shelf_id ?? ''), undefined, {
                numeric: true,
                sensitivity: 'base'
            })
        );

        const rows = sorted.map(movie => {
            const year = typeof movie.year === 'number' ? movie.year : (movie.year ? Number(movie.year) : '');
            const duration = typeof movie.duration_minutes === 'number'
                ? movie.duration_minutes
                : (movie.duration_minutes ? Number(movie.duration_minutes) : '');
            const tmdbId = typeof movie.tmdb_id === 'number'
                ? movie.tmdb_id
                : (movie.tmdb_id ? Number(movie.tmdb_id) : '');
            const imdbId = movie.imdb_id || '';

            return [
                movie.shelf_id ?? '',
                movie.original_title || movie.greek_title || '',
                movie.director || '',
                movie.greek_title || '',
                movie.actors || '',
                Number.isFinite(year) && year !== 0 ? year : '',
                Number.isFinite(duration) && duration > 0 ? duration : '',
                Array.isArray(movie.genres) ? movie.genres.join(', ') : '',
                Array.isArray(movie.subgenres) ? movie.subgenres.join(', ') : '',
                Array.isArray(movie.tags) ? movie.tags.join(', ') : '',
                imdbId,
                imdbId ? `https://www.imdb.com/title/${imdbId}/` : '',
                Number.isFinite(tmdbId) && tmdbId > 0 ? tmdbId : '',
                movie.date_added || ''
            ];
        });

        const contentTypesXml =
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
            '</Types>';

        const rootRelsXml =
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
            '</Relationships>';

        const workbookXml =
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<sheets><sheet name="Film-O-List" sheetId="1" r:id="rId1"/></sheets>' +
            '</workbook>';

        const workbookRelsXml =
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
            '</Relationships>';

        return buildZip([
            { name: '[Content_Types].xml', content: contentTypesXml },
            { name: '_rels/.rels', content: rootRelsXml },
            { name: 'xl/workbook.xml', content: workbookXml },
            { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
            { name: 'xl/styles.xml', content: buildStylesXml() },
            { name: 'xl/worksheets/sheet1.xml', content: buildWorksheetXml(columns, rows) }
        ]);
    }

    function exportMoviesToXlsx(movies, filename) {
        const bytes = createMoviesXlsxBytes(movies);
        const blob = new Blob([bytes], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    if (typeof window !== 'undefined') {
        window.exportMoviesToXlsx = exportMoviesToXlsx;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { createMoviesXlsxBytes, exportMoviesToXlsx };
    }
})();
