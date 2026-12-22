import React, {createContext, useContext, useEffect, useRef, useState} from 'react';
import {Document, Page, pdfjs} from 'react-pdf';
import {createOnDemandPdfDocument} from '../../utils/onDemandPdfDocument';
import {REMOTE_PAGE_FALLBACK_MS} from '../../utils/remotePageLoading';
import {getPdfJsDocumentOptions} from '../../utils/pdfjsRuntime';

const OnDemandContext = createContext(null);

// Canvas viewing needs a persistent PDF.js document, but not React-PDF's
// reusable source cache (which keeps a second full file buffer). Pass ownership
// of the bytes directly to PDF.js and keep the native document/page APIs.
function DirectPdfDocument({file, onLoadSuccess, onLoadError, children, loading, error}) {
  const callbacks = useRef({onLoadSuccess, onLoadError});
  callbacks.current = {onLoadSuccess, onLoadError};
  const [state, setState] = useState({file: null, pdf: null, failed: false});
  useEffect(() => {
    let live = true, task = null;
    setState({file, pdf: null, failed: false});
    const load = async () => {
      let source = {data: new Uint8Array(await file.arrayBuffer())};
      if (!live) return;
      task = pdfjs.getDocument({...getPdfJsDocumentOptions(), ...source});
      source = null;
      task.onPassword = (updatePassword, reason) => updatePassword(window.prompt(
        reason === 2 ? '密码错误，请重新输入 PDF 密码' : '请输入 PDF 密码'
      ));
      const pdf = await task.promise;
      if (!live) return;
      setState({file, pdf, failed: false});
      callbacks.current.onLoadSuccess?.(pdf);
    };
    load().catch(async reason => {
      if (!live) return;
      await task?.destroy().catch(() => {});
      if (!live) return;
      setState({file, pdf: null, failed: true});
      callbacks.current.onLoadError?.(reason);
    });
    // Keep the worker throughout viewing: no idle destruction/reload penalty
    // when the user resumes turning pages or zooming.
    return () => { live = false; void task?.destroy().catch(() => {}); };
  }, [file]);
  const current = state.file === file;
  return <div className="react-pdf__Document">
    {current && state.pdf ? <OnDemandContext.Provider value={state.pdf}>{children}</OnDemandContext.Provider>
      : current && state.failed ? error : loading}
  </div>;
}

export function OnDemandPdfPage(props) {
  const pdf = useContext(OnDemandContext);
  return <Page {...props} {...(pdf ? {pdf, suspense: false} : {})} />;
}

function BrowserDocument({file, knownPageCount, eager, onLoadSuccess, onLoadError, children, loading, error}) {
  const callbacks = useRef({onLoadSuccess, onLoadError});
  callbacks.current = {onLoadSuccess, onLoadError};
  const [state, setState] = useState({file: null, pdf: null, ready: false, failed: false});
  useEffect(() => {
    let live = true;
    const pdf = createOnDemandPdfDocument({file, pdfjs,
      onReady: document => {
        if (!live) return;
        setState(previous => ({...previous, ready: true, failed: false}));
        callbacks.current.onLoadSuccess(document);
      },
      onState: diagnostic => {
        if (live) window.__luotuOnDemandPdf = {...diagnostic, fileBytes: Number(file?.size || 0)};
      }
    });
    setState({file, pdf, ready: false, failed: false});
    return () => { live = false; void pdf.destroy(); };
  }, [file]);
  const pdf = state.file === file ? state.pdf : null;
  useEffect(() => {
    if (!pdf) return undefined;
    pdf.setPageCount(Number(knownPageCount));
    if (!eager && Number(knownPageCount) > 0) return undefined;
    let cancelled = false;
    // Cached metadata gets the same 700 ms opportunity as the page image.
    const timer = setTimeout(() => {
      pdf.ensure().catch(reason => {
        if (cancelled || reason?.name === 'AbortError') return;
        setState(previous => previous.pdf === pdf ? {...previous, failed: true} : previous);
        callbacks.current.onLoadError(reason);
      });
    }, eager ? 0 : REMOTE_PAGE_FALLBACK_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [pdf, knownPageCount, eager]);
  return <div className="react-pdf__Document">
    {pdf && state.ready ? <OnDemandContext.Provider value={pdf}>{children}</OnDemandContext.Provider>
      : state.failed ? error : loading}
  </div>;
}

const documentOptions = getPdfJsDocumentOptions();

export function OnDemandPdfDocument({enabled, direct = false, knownPageCount, eager, ...props}) {
  if (direct) return <DirectPdfDocument {...props} />;
  return enabled ? <BrowserDocument {...props} knownPageCount={knownPageCount} eager={eager} /> : <Document {...props} options={documentOptions} />;
}
