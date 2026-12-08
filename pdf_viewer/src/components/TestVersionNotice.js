import React from 'react';
import styled from 'styled-components';

const Notice = styled.div`
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  padding: 3px 9px;
  background: #fff7e6;
  color: #873800;
  border: 1px solid #ffd591;
  border-radius: 6px;
  font-size: 12px;
  line-height: 22px;
  a { color: #0958d9; font-weight: 600; text-decoration: underline; }
  a:focus-visible { outline: 2px solid #0958d9; outline-offset: 3px; }
`;

export default function TestVersionNotice() {
  if (window.location.port !== '3015') return null;

  const productionUrl = new URL(window.location.href);
  productionUrl.port = '3005';

  return (
    <Notice role="note" aria-label="测试版提示">
      <span><strong>测试版</strong> · 功能可能不稳定</span>
      <a href={productionUrl.href} target="_blank" rel="noopener noreferrer">
        打开正式版 ↗
      </a>
    </Notice>
  );
}
