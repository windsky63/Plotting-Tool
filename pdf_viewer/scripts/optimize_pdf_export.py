"""Lossless rewrite only; reject output that fails document/attachment checks."""
import hashlib
import json
import math
import re
import sys
import fitz


def attachments(doc):
    result = []
    for i in range(doc.embfile_count()):
        info = doc.embfile_info(i)
        result.append((info.get('name'), info.get('filename'),
                       hashlib.sha256(doc.embfile_get(i)).hexdigest()))
    return result


def page_signature(page):
    # Bounded validation raster; no full-resolution image accumulation.
    scale = min(1, math.sqrt(500000 / max(1, page.rect.width * page.rect.height)))
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=True)
    digest = hashlib.sha256(pix.samples).hexdigest()
    return (tuple(page.mediabox), tuple(page.cropbox), page.rotation,
            page.get_text(), pix.width, pix.height, digest)


def has_digital_signature(doc):
    # SigFlags=1 only declares signature fields, including empty ones.
    for page in doc:
        for widget in page.widgets() or []:
            if widget.field_type == fitz.PDF_WIDGET_TYPE_SIGNATURE and widget.is_signed:
                return True
    # Also protect signature dictionaries without a visible page widget.
    for xref in range(1, doc.xref_length()):
        try:
            if (doc.xref_get_key(xref, 'Type') == ('name', '/Sig') and
                    doc.xref_get_key(xref, 'ByteRange')[0] == 'array'):
                return True
        except Exception as error:
            # pdf-lib deletes removed signature fields, leaving unused object
            # numbers. MuPDF raises when querying these normal xref holes.
            # Do not hide any other parsing or signature inspection failure.
            if f'cannot find object in xref ({xref} 0 R)' not in str(error):
                raise
    return False


def optimize(source, target):
    with open(source, 'rb') as stream:
        stream.seek(0, 2)
        size = stream.tell()
        stream.seek(max(0, size - 65536))
        identities = re.findall(rb'%LUOTU_DRAFT_IDENTITY_V1:[^\r\n]+', stream.read())
    with fitz.open(source) as doc:
        if doc.is_encrypted or has_digital_signature(doc):
            raise ValueError('Encrypted or signed PDF: preserve original export')
        original_attachments = attachments(doc)
        annotation_names = [item[0] for item in original_attachments if item[0] == 'annotations.json']
        if len(annotation_names) > 1:
            raise ValueError('Ambiguous annotation attachments')
        doc.save(target, garbage=4, deflate=True, incremental=False, no_new_id=True)
        with fitz.open(target) as result:
            if len(doc) != len(result) or doc.metadata != result.metadata:
                raise ValueError('Page count or metadata changed')
            if doc.get_toc() != result.get_toc() or original_attachments != attachments(result):
                raise ValueError('Bookmarks or attachments changed')
            for index in range(len(doc)):
                if page_signature(doc[index]) != page_signature(result[index]):
                    raise ValueError('Page validation failed: %d' % (index + 1))
                fitz.TOOLS.store_shrink(100)
    if identities:
        with open(target, 'ab') as stream:
            stream.write(b'\n' + identities[-1] + b'\n')
    return {'validated': True}


if __name__ == '__main__':
    print(json.dumps(optimize(sys.argv[1], sys.argv[2])))
