import React, { useEffect, useRef, useState } from 'react';
import { Button, Modal } from 'antd';
import { PrinterOutlined } from '@ant-design/icons';

async function mergeLabels(rows, request, onProgress) {
  const { PDFDocument } = await import('pdf-lib');
  const merged = await PDFDocument.create();
  // Read one original at a time and keep the list order, including all pages of each label.
  for (const [index, row] of rows.entries()) {
    onProgress(index + 1);
    const label = row.tracking || '#' + row.id;
    const file = await request('/orders/' + row.id + '/pdf').catch(error => {
      throw Error('发货单 ' + label + ' 读取失败，整批未打印。' + error.message);
    });
    try {
      const source = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
      if (!source.getPageCount()) throw Error('空文件');
      const pages = await merged.copyPages(source, source.getPageIndices());
      for (const page of pages) merged.addPage(page);
    } catch {
      throw Error('发货单 ' + label + ' 的 PDF 无法解析，整批未打印。请检查原件。');
    }
  }
  const file = new Blob([await merged.save()], { type: 'application/pdf' });
  return { file, count: rows.length, pages: merged.getPageCount() };
}

function PrintPreview({ batch, close }) {
  const [url, setUrl] = useState('');
  const [manual, setManual] = useState(navigator.pdfViewerEnabled === false);
  const frame = useRef(null);
  const attempted = useRef(false);
  useEffect(() => {
    const src = URL.createObjectURL(batch.file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [batch]);

  function print() {
    try {
      frame.current.contentWindow.print();
    } catch {
      setManual(true);
    }
  }

  return (
    <Modal open width={900} style={{ top: 24 }} onCancel={close} maskClosable={false}
      title={'批量打印 · ' + batch.count + ' 单，共 ' + batch.pages + ' 页'}
      footer={<>
        <Button onClick={close}>关闭</Button>
        <Button href={url} download={'发货单-' + batch.count + '单.pdf'}>下载合并 PDF</Button>
        {!manual && <Button type="primary" onClick={print}>打印</Button>}
      </>}
    >
      <p>{manual ? '浏览器无法直接打印，请下载合并 PDF 后打印。' : '若打印窗口未弹出，请点击下方「打印」。'}
        打印不会自动更改发货单状态。</p>
      {!manual && url && (
        <iframe ref={frame} title="发货单打印预览" src={url} style={{ width: '100%', height: '65vh', border: 0 }}
          onLoad={() => {
            if (attempted.current) return;
            attempted.current = true;
            print();
          }}
        />
      )}
    </Modal>
  );
}

export default function ShippingBatchPrint({ rows, request, run }) {
  const [progress, setProgress] = useState(0);
  const [batch, setBatch] = useState(null);
  const missing = rows.filter(row => !row.pdf);
  async function prepare() {
    setProgress(1);
    try {
      setBatch(await mergeLabels(rows, request, setProgress));
    } finally {
      setProgress(0);
    }
  }
  return (
    <>
      <button type="button" disabled={!rows.length || !!missing.length || !!batch} onClick={() => run(prepare)}
        title="按列表顺序打印选中的发货单 PDF">
        <PrinterOutlined /> {progress ? '准备中 ' + progress + '/' + rows.length : '打印'}
        {!progress && rows.length > 0 && '（' + rows.length + '）'}
      </button>
      {missing.length > 0 && (
        <small role="status">请取消勾选缺少 PDF 的发货单（{missing.map(r => r.tracking || '#' + r.id).join('、')}）</small>
      )}
      {batch && <PrintPreview batch={batch} close={() => setBatch(null)} />}
    </>
  );
}
