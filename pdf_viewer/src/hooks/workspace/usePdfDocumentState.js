import { useState, useRef } from 'react';

// Shared document state used by opening, recognition, editing and saving.
export default function usePdfDocumentState() {
  const [pdfFile, setPdfFile] = useState(null);
  const pdfOpenRequestRef = useRef(0);
  const [pdfDocumentForBatchSizing, setPdfDocumentForBatchSizing] = useState(null);
  const [pdfFileName, setPdfFileName] = useState('');
  const [pdfFilePath, setPdfFilePath] = useState(null);
  const [pdfArrayBuffer, setPdfArrayBuffer] = useState(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [scale, setScale] = useState(1.0);
  const [pageSize, setPageSize] = useState({ width: 1190, height: 841 });

  return {
    pdfFile,
    setPdfFile,
    pdfOpenRequestRef,
    pdfDocumentForBatchSizing,
    setPdfDocumentForBatchSizing,
    pdfFileName,
    setPdfFileName,
    pdfFilePath,
    setPdfFilePath,
    pdfArrayBuffer,
    setPdfArrayBuffer,
    currentPage,
    setCurrentPage,
    totalPages,
    setTotalPages,
    scale,
    setScale,
    pageSize,
    setPageSize,
  };
}
