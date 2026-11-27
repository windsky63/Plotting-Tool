import { useState, useCallback, useEffect } from 'react';
import { isSupportSectionHeader, isAnyMaterialSectionHeader } from '../../utils/scaffoldRecognitionUtils';
// Normalize recognition rows and manage material binding state.
export default function useMaterialBinding({
  currentPage,
  pdfFilePath,
  pdfFile,
  pdfFileName,
}) {
  const [materialBindingRows, setMaterialBindingRows] = useState([]);

  const handleMaterialRowsChange = useCallback((materials = [], rawLogicalRows = [], sourcePage = currentPage) => {
    const normalizeText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const sourceDocument = String(
      pdfFilePath ||
      (pdfFile ? `${pdfFile.name || pdfFileName || 'document'}:${pdfFile.size || ''}:${pdfFile.lastModified || ''}` : '') ||
      pdfFileName ||
      ''
    ).trim();
    const normalizeForSimilarity = (value) => normalizeText(value)
      .toUpperCase()
      .replace(/[\s|,;:：，；。.'"`~!@#$%^&*()_+=[\]{}<>?/\\-]+/g, '');
    const getSimilarity = (left, right) => {
      if (left === right) return 1;
      if (!left || !right) return 0;
      const a = left.length <= right.length ? left : right;
      const b = left.length <= right.length ? right : left;
      const previous = Array.from({ length: a.length + 1 }, (_, index) => index);
      for (let i = 1; i <= b.length; i++) {
        let prevDiagonal = previous[0];
        previous[0] = i;
        for (let j = 1; j <= a.length; j++) {
          const temp = previous[j];
          previous[j] = b[i - 1] === a[j - 1]
            ? prevDiagonal
            : Math.min(previous[j - 1], previous[j], prevDiagonal) + 1;
          prevDiagonal = temp;
        }
      }
      const distance = previous[a.length];
      return 1 - distance / Math.max(left.length, right.length);
    };
    const isMaterialHeaderRow = (row) => {
      const id = normalizeText(row.materialId || row.column1);
      const description = normalizeText(row.description || row.text || row.column2);
      const specification = normalizeText(row.specification || row.diameter || row.column3);
      const code = normalizeText(row.materialCode || row.column4);
      const quantity = normalizeText(row.quantity || row.column5);
      const combined = `${id} ${specification} ${description}`.toUpperCase();
      if (!combined.trim()) return true;
      if (/COMPONENT\s+DESCRIPTION|PT\s*NO|ITEM\s+CODE|QTY/.test(combined) && !code && !quantity) return true;
      if (/^(PIPE|FITTINGS?|FLANGES?|GASKETS?|SUPPORTS?|BOLTS?|NUTS?|VALVES?\s*\/?\s*IN-?LINE\s+ITEMS?|FABRICATION\s+ITEMS?|ERECTION\s+ITEMS?|CUT\s+PIECE\s+LIST|WELD\s+LIST)$/i.test(description)) return true;
      return false;
    };
    const normalizeMaterialIdentityValue = (value) => normalizeForSimilarity(String(value || ''));
    const buildMaterialComparableKey = (row) => {
      if (row.standardMaterialColumns) {
        const materialSpec = row.specification || row.diameter || '';
        return [
          row.sourceDocument,
          row.pipelineNumber,
          row.description,
          materialSpec,
          row.materialCode
        ].map(normalizeMaterialIdentityValue).join('|');
      }
      return [
        row.sourceDocument,
        row.pipelineNumber,
        row.description,
        row.specification,
        row.diameter,
        row.materialCode,
        row.unit,
        row.jointType,
        row.type
      ].map(normalizeMaterialIdentityValue).join('|');
    };
    const parseMaterialQuantity = (value) => {
      const text = normalizeText(value).replace(/,/g, '');
      const match = text.match(/\d+(?:\.\d+)?/);
      return match ? Number(match[0]) : null;
    };
    const formatMaterialQuantity = (value) => {
      if (!Number.isFinite(value)) return '';
      return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6)));
    };
    const mergeMaterialRows = (existing, row) => {
      const existingQuantity = parseMaterialQuantity(existing.quantity);
      const rowQuantity = parseMaterialQuantity(row.quantity);
      const canSumQuantity = Number.isFinite(existingQuantity) && Number.isFinite(rowQuantity);
      const mergedQuantity = canSumQuantity
        ? formatMaterialQuantity(existingQuantity + rowQuantity)
        : (existing.quantity || row.quantity || '');
      const sourcePages = Array.from(new Set([
        ...(Array.isArray(existing.sourcePages) ? existing.sourcePages : [existing.sourcePage]),
        ...(Array.isArray(row.sourcePages) ? row.sourcePages : [row.sourcePage])
      ].filter(value => value !== undefined && value !== null && value !== '')));
      return {
        ...existing,
        quantity: mergedQuantity,
        sourcePages,
        sourcePage: existing.sourcePage || row.sourcePage,
        mergedMaterialIds: Array.from(new Set([
          ...(existing.mergedMaterialIds || [existing.materialId]),
          row.materialId
        ].filter(Boolean))),
        rawMaterial: {
          ...(existing.rawMaterial || {}),
          QTY: mergedQuantity,
          quantity: mergedQuantity,
          ['数量']: mergedQuantity
        }
      };
    };

    const sourceMaterials = (Array.isArray(materials) && materials.length > 0)
      ? materials
      : (rawLogicalRows || []).map((raw) => {
          if (!Array.isArray(raw)) return raw;
          return {
            column1: raw[0],
            column2: raw[1],
            column3: raw[2],
            column4: raw[3],
            column5: raw[4],
            column6: raw[5],
            column7: raw[6],
            column8: raw[7],
            column9: raw[8],
            column10: raw[9],
            column11: raw[10]
          };
        });

    const rows = (sourceMaterials || []).map((material, index) => {
      const raw = rawLogicalRows?.[index] || (Array.isArray(material) ? material : []);
      const materialId = material.序号 || material.ID || material.id || material.column1 || raw[0] || index + 1;
      const description = material.材料描述 || material.DESCRIPTION || material.description || material.text || material.column2 || raw[1] || '';
      const specification = material.规格 || material.ND || material.specification || material.column3 || raw[2] || '';
      const materialCode = material.材料代码 || material.材料编码 || material.ITEM_CODE || material.itemCode || material.column4 || raw[3] || '';
      const quantity = material.数量 || material.QTY || material.quantity || material.column5 || raw[4] || '';
      const unit = material.单位 || material.unit || material.column6 || raw[5] || '';
      const type = material.类型 || material.type || material.column7 || raw[6] || '';
      const rowSourcePage = material.sourcePage || sourcePage;
      const pipelineNumber = material.pipelineNumber || raw[5] || raw[7] || '';
      const drawingNumber = raw[8] || material.图号 || '';
      const ocrPage = raw[9] || material.OCR页码 || '';
      const calculatedPage = material.calculatedPage || raw[10] || rowSourcePage || '';
      const documentPart = sourceDocument || 'document';
      const materialIdentityKey = [
        documentPart,
        pipelineNumber,
        description,
        specification,
        materialCode,
        unit,
        type
      ].map(value => normalizeForSimilarity(String(value || ''))).join('|');

      return {
        key: materialIdentityKey || material.key || `${documentPart}-${rowSourcePage}-${index}`,
        materialId: String(materialId || ''),
        description: String(description || ''),
        specification: String(specification || ''),
        materialCode: String(materialCode || ''),
        quantity: String(quantity || ''),
        unit: String(unit || ''),
        type: String(type || ''),
        pipelineNumber: String(pipelineNumber || ''),
        drawingNumber: String(drawingNumber || ''),
        ocrPage: String(ocrPage || ''),
        calculatedPage: String(calculatedPage || ''),
        sourceDocument,
        sourcePage: rowSourcePage,
        rawMaterial: material,
        rawLogicalRow: raw
      };
    });

    const pickMaterialField = (material, keys, fallback = '') => {
      for (const key of keys) {
        if (material && material[key] !== undefined && material[key] !== null && material[key] !== '') {
          return material[key];
        }
      }
      return fallback;
    };

    const getMaterialColumn = (material, raw, index) => {
      const columnKey = `column${index + 1}`;
      if (material && material[columnKey] !== undefined && material[columnKey] !== null && material[columnKey] !== '') {
        return material[columnKey];
      }
      return Array.isArray(raw) ? raw[index] : '';
    };

    const getMaterialRowColumns = (material, raw) => {
      const maxColumnCount = Math.max(
        Array.isArray(raw) ? raw.length : 0,
        ...Object.keys(material || {})
          .map(key => /^column(\d+)$/.exec(key))
          .filter(Boolean)
          .map(match => Number(match[1]))
      );
      return Array.from({ length: Math.max(maxColumnCount, 5) }, (_, index) => normalizeText(getMaterialColumn(material, raw, index)));
    };

    const findHeaderColumnIndex = (columns, patterns) => {
      return columns.findIndex((value) => {
        const normalized = value.toUpperCase().replace(/\s+/g, ' ').trim();
        return patterns.some(pattern => pattern.test(normalized));
      });
    };

    const getMaterialHeaderMap = () => {
      const candidates = [
        ...(sourceMaterials || []).map((material, index) => ({
          material,
          raw: rawLogicalRows?.[index] || (Array.isArray(material) ? material : [])
        })),
        ...(rawLogicalRows || []).map(raw => ({ material: Array.isArray(raw) ? {} : raw, raw }))
      ];

      for (const candidate of candidates) {
        const columns = getMaterialRowColumns(candidate.material || {}, candidate.raw || []);
        const idIndex = findHeaderColumnIndex(columns, [/^PT\s*NO\.?$/, /^PART\s*NO\.?$/, /^ID$/, /^序号$/]);
        const descriptionIndex = findHeaderColumnIndex(columns, [/COMPONENT\s+DESCRIPTION/, /MATERIAL\s+DESCRIPTION/, /^DESCRIPTION$/, /材料描述/]);
        const diameterIndex = findHeaderColumnIndex(columns, [/^D[NN](?:\s*\(.*\))?$/, /^NPS$/, /^SIZE(?:\s*\(.*\))?$/, /管径/, /^规格$/]);
        const codeIndex = findHeaderColumnIndex(columns, [/ITEM\s+CODE/, /MATERIAL\s+CODE/, /材料代?码/, /材料编码/, /^CODE$/]);
        const quantityIndex = findHeaderColumnIndex(columns, [/^QTY$/, /^QUANTITY$/, /^数量$/]);

        if (descriptionIndex >= 0 && diameterIndex >= 0 && codeIndex >= 0) {
          return {
            idIndex: idIndex >= 0 ? idIndex : 0,
            descriptionIndex,
            diameterIndex,
            codeIndex,
            quantityIndex: quantityIndex >= 0 ? quantityIndex : -1
          };
        }
      }

      return null;
    };

    const materialHeaderMap = getMaterialHeaderMap();
    const supportSectionByIndex = new Map();
    let inSupportMaterialSection = false;

    (sourceMaterials || []).forEach((material, index) => {
      const raw = rawLogicalRows?.[index] || (Array.isArray(material) ? material : []);
      const columns = getMaterialRowColumns(material || {}, raw || []);
      const description = materialHeaderMap
        ? normalizeText(columns[materialHeaderMap.descriptionIndex] || '')
        : normalizeText(columns[1] || material?.description || material?.DESCRIPTION || material?.text || material?.column2 || '');
      const supportHeader = columns.find(value => isSupportSectionHeader(value));
      const anySectionHeader = columns.find(value => isAnyMaterialSectionHeader(value));

      if (isSupportSectionHeader(description) || supportHeader) {
        inSupportMaterialSection = true;
        supportSectionByIndex.set(index, false);
        return;
      }

      if (isAnyMaterialSectionHeader(description) || anySectionHeader) {
        inSupportMaterialSection = false;
        supportSectionByIndex.set(index, false);
        return;
      }

      supportSectionByIndex.set(index, inSupportMaterialSection);
    });

    const pickSupportDescriptionFromColumns = (columns, headerMap) => {
      const ignoredIndexes = new Set([
        headerMap?.idIndex,
        headerMap?.diameterIndex,
        headerMap?.codeIndex,
        headerMap?.quantityIndex
      ].filter(index => Number.isInteger(index) && index >= 0));

      const headerWords = /^(PART\s*NO\.?|PT\s*NO\.?|ITEM\s*CODE|SIZE(?:\s*\(.*\))?|ACC|QTY|QUANTITY|MATERIAL\s+DESCRIPTION|COMPONENT\s+DESCRIPTION|DESCRIPTION)$/i;
      const candidates = columns
        .map((value, index) => ({ value: normalizeText(value), index }))
        .filter(({ value, index }) => {
          if (!value || ignoredIndexes.has(index)) return false;
          if (headerWords.test(value)) return false;
          if (isAnyMaterialSectionHeader(value)) return false;
          if (/^\d+(?:\.\d+)?(?:\s*[A-Z]+)?$/i.test(value)) return false;
          return /[A-Z]/i.test(value) && /\d/.test(value) && value.length >= 4;
        })
        .map(candidate => ({
          ...candidate,
          score:
            candidate.value.length +
            (/[;；,，/]/.test(candidate.value) ? 20 : 0) +
            (/-/.test(candidate.value) ? 12 : 0) +
            (/\bSUPPORTS?\b|支架/i.test(candidate.value) ? 30 : 0)
        }))
        .sort((a, b) => b.score - a.score);

      return candidates[0]?.value || '';
    };

    const getStandardMaterialColumns = (material, raw, isSupportSectionRow = false) => {
      if (materialHeaderMap) {
        const columns = getMaterialRowColumns(material, raw);
        const materialId = columns[materialHeaderMap.idIndex] || '';
        const description = columns[materialHeaderMap.descriptionIndex] || (isSupportSectionRow ? pickSupportDescriptionFromColumns(columns, materialHeaderMap) : '');
        const dn = columns[materialHeaderMap.diameterIndex] || '';
        const itemCode = columns[materialHeaderMap.codeIndex] || '';
        const qty = materialHeaderMap.quantityIndex >= 0 ? (columns[materialHeaderMap.quantityIndex] || '') : '';
        const isHeader = /COMPONENT\s+DESCRIPTION|MATERIAL\s+DESCRIPTION|^DESCRIPTION$|材料描述/i.test(description);
        const isSectionHeader = /^(PIPE|FITTINGS?|FLANGES?|GASKETS?|SUPPORTS?|BOLTS?|NUTS?|VALVES?\s*\/?\s*IN-?LINE\s+ITEMS?)$/i.test(description);
        const hasMaterialText = (
          /管|弯头|弯管|三通|法兰|垫片|阀|螺栓|支架|短型直管|PIPE|ELBOW|TEE|FLANGE|GASKET|VALVE|BOLT|SUPPORT/.test(description.toUpperCase())
          || /;|；|,|，|\//.test(description)
        );
        const hasEnoughData = isSupportSectionRow
          ? !!description && (!!dn || !!itemCode || !!materialId)
          : description && dn && itemCode;

        if (!isHeader && !isSectionHeader && hasEnoughData && (hasMaterialText || isSupportSectionRow)) {
          return {
            materialId,
            description,
            diameter: dn,
            specification: dn,
            materialCode: itemCode,
            quantity: qty
          };
        }
      }

      // Standard isometric material lists can arrive without their header row.
      // Their fixed order is:
      // PART NO. | ITEM CODE | SIZE | ACC | MATERIAL DESCRIPTION | QTY
      const standardListColumns = [0, 1, 2, 3, 4, 5]
        .map(index => normalizeText(getMaterialColumn(material, raw, index)));
      const [
        standardPtNo,
        standardItemCode,
        standardDn,
        ,
        standardDescription,
        standardQty
      ] = standardListColumns;
      const standardDescriptionUpper = standardDescription.toUpperCase();
      const isStandardMaterialRow =
        /^\d+[A-Z]?$/.test(standardPtNo) &&
        !!standardItemCode &&
        /^\d+(?:\s*(?:X|×)\s*\d+)?(?:\s*[A-Z]+)?$/i.test(standardDn) &&
        /管|弯头|弯管|三通|法兰|垫片|阀|螺栓|支架|PIPE|ELBOW|TEE|FLANGE|GASKET|VALVE|BOLT|SUPPORT/.test(standardDescriptionUpper);
      if (isStandardMaterialRow) {
        return {
          materialId: standardPtNo,
          description: standardDescription,
          diameter: standardDn,
          specification: standardDn,
          materialCode: standardItemCode,
          quantity: standardQty
        };
      }

      const columns = [0, 1, 2, 3, 4].map(index => normalizeText(getMaterialColumn(material, raw, index)));
      const [ptNo, description, dn, itemCode, qty] = columns;
      const upperDescription = description.toUpperCase();
      const upperItemCode = itemCode.toUpperCase();
      const isSectionHeader = /^(PIPE|FITTINGS?|FLANGES?|GASKETS?|SUPPORTS?|BOLTS?|NUTS?|VALVES?\s*\/?\s*IN-?LINE\s+ITEMS?)$/i.test(description);
      const looksLikePtNo = /^\d+[A-Z]?$/.test(ptNo);
      const looksLikeDn = /^\d+(?:\s*(?:X|×)\s*\d+)?(?:\s*[A-Z]+)?$/i.test(dn);
      const looksLikeItemCode = /[A-Z]{2,}[\w./-]*\d/i.test(upperItemCode) || /_/.test(itemCode);
      const looksLikeQty = /^\d+(?:\.\d+)?(?:\s*[A-Z]+)?$/i.test(qty);
      const hasMaterialText = (
        /管|弯头|弯管|三通|法兰|垫片|阀|螺栓|支架|短型直管|PIPE|ELBOW|TEE|FLANGE|GASKET|VALVE|BOLT|SUPPORT/.test(upperDescription)
        || /;|；|,|，|\//.test(description)
      );

      if (!looksLikePtNo || !description || isSectionHeader || !looksLikeDn || !looksLikeItemCode || !looksLikeQty || !hasMaterialText) {
        return null;
      }

      return {
        materialId: ptNo,
        description,
        diameter: dn,
        specification: dn,
        materialCode: itemCode,
        quantity: qty
      };
    };

    const normalizedRows = rows.map((row, index) => {
      const material = row.rawMaterial || {};
      const raw = row.rawLogicalRow || [];
      const isSupportSectionRow = supportSectionByIndex.get(index) === true;
      const standardColumns = getStandardMaterialColumns(material, raw, isSupportSectionRow);
      const materialId = material['序号'] || material.ID || material.id || material.column1 || raw[0] || row.materialId || index + 1;
      const diameter = material['管径'] || material.ND || material.diameter || material['规格'] || material.specification || material.column3 || raw[2] || row.specification || '';
      const description = material['材料描述'] || material.DESCRIPTION || material.description || material.text || material.column2 || raw[1] || row.description || '';
      const specification = material['规格'] || material.ND || material.specification || material.diameter || material.column3 || raw[2] || row.specification || '';
      const materialCode = material['材料代码'] || material['材料编码'] || material.ITEM_CODE || material.itemCode || material.column4 || row.materialCode || '';
      const quantity = material['焊缝数量'] || material['焊点数量'] || material.QTY || material.quantity || material.column5 || raw[4] || row.quantity || '';
      const unit = standardColumns
        ? (material['单位'] || material.unit || '')
        : (material['单位'] || material.unit || material.column6 || row.unit || '');
      const jointType = standardColumns
        ? (material['接头形式'] || material.jointType || material.Type || material.type || '')
        : (material['接头形式'] || material.jointType || material.Type || material.type || material.column7 || row.jointType || row.type || '');

      const normalizedRow = {
        ...row,
        materialId: String(standardColumns?.materialId || pickMaterialField(material, ['\u5e8f\u53f7', 'ID', 'id'], raw[0] || materialId || '') || ''),
        diameter: String(standardColumns?.diameter || pickMaterialField(material, ['\u7ba1\u5f84', 'ND', 'DN', 'diameter'], row.diameter || row.specification || '') || ''),
        description: String(standardColumns?.description || pickMaterialField(material, ['\u6750\u6599\u63cf\u8ff0', 'DESCRIPTION', 'description', 'text'], description || '') || ''),
        specification: String(standardColumns?.specification || pickMaterialField(material, ['\u89c4\u683c', 'specification'], specification || diameter || '') || ''),
        materialCode: String(standardColumns?.materialCode || pickMaterialField(material, ['\u6750\u6599\u4ee3\u7801', '\u6750\u6599\u7f16\u7801', 'ITEM_CODE', 'itemCode'], materialCode || '') || ''),
        quantity: String(standardColumns?.quantity || pickMaterialField(material, ['\u6570\u91cf', '\u710a\u7f1d\u6570\u91cf', '\u710a\u70b9\u6570\u91cf', 'QTY', 'quantity'], quantity || '') || ''),
        unit: String(pickMaterialField(material, ['\u5355\u4f4d', 'unit'], unit || '') || ''),
        jointType: String(pickMaterialField(material, ['\u63a5\u5934\u5f62\u5f0f', 'jointType', 'Type', 'type'], jointType || '') || ''),
        type: String(row.type || jointType || ''),
        isSupportSectionMaterial: isSupportSectionRow,
        standardMaterialColumns: !!standardColumns
      };
      return {
        ...normalizedRow,
        key: buildMaterialComparableKey(normalizedRow)
      };
    }).filter(row => !isMaterialHeaderRow(row));

    const dedupedRows = [];
    const dedupeIndex = new Map();
    normalizedRows.forEach((row) => {
      const dedupeKey = buildMaterialComparableKey(row);
      if (dedupeIndex.has(dedupeKey)) {
        const existingIndex = dedupeIndex.get(dedupeKey);
        dedupedRows[existingIndex] = mergeMaterialRows(dedupedRows[existingIndex], row);
        return;
      }
      dedupeIndex.set(dedupeKey, dedupedRows.length);
      dedupedRows.push({
        ...row,
        sourcePages: Array.from(new Set([row.sourcePage].filter(value => value !== undefined && value !== null && value !== '')))
      });
    });

    setMaterialBindingRows(dedupedRows);
  }, [currentPage, pdfFileName, pdfFilePath, pdfFile]);

  useEffect(() => {
    setMaterialBindingRows([]);
  }, [pdfFileName]);

  // 批量更新计数器和定时器

  return {
    materialBindingRows,
    handleMaterialRowsChange,
  };
}
