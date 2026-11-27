import styled from 'styled-components';

export const AppContainer = styled.div`
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: #f5f5f5;
  position: relative;
`;

export const DragOverlay = styled.div`
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(24, 144, 255, 0.1);
  border: 3px dashed #1890ff;
  display: ${props => props.$show ? 'flex' : 'none'};
  align-items: center;
  justify-content: center;
  z-index: 9999;
  pointer-events: none;
`;

export const DragOverlayText = styled.div`
  background: white;
  padding: 30px 50px;
  border-radius: 8px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  font-size: 20px;
  color: #1890ff;
  font-weight: 500;
`;

export const ReplaceDragFrame = styled.div`
  position: absolute;
  top: 16px;
  right: 16px;
  bottom: 16px;
  left: 16px;
  border: 2px dashed rgba(24, 144, 255, 0.45);
  border-radius: 14px;
  background: rgba(24, 144, 255, 0.04);
  box-shadow: inset 0 0 0 1px rgba(24, 144, 255, 0.08);
  opacity: ${props => props.$show ? 1 : 0};
  transform: ${props => props.$show ? 'scale(1)' : 'scale(0.985)'};
  transition: opacity 0.18s ease, transform 0.18s ease;
  pointer-events: none;
  z-index: 20;
`;

export const ReplaceDragBadge = styled.div`
  position: absolute;
  top: 24px;
  right: 24px;
  padding: 8px 14px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.96);
  border: 1px solid rgba(24, 144, 255, 0.2);
  box-shadow: 0 8px 24px rgba(24, 144, 255, 0.12);
  color: #1677ff;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
  opacity: ${props => props.$show ? 1 : 0};
  transform: ${props => props.$show ? 'translateY(0)' : 'translateY(-6px)'};
  transition: opacity 0.18s ease, transform 0.18s ease;
  pointer-events: none;
  z-index: 21;
`;

export const ContentContainer = styled.div`
  display: flex;
  flex: 1;
  position: relative;
  isolation: isolate;
  z-index: 0;
  overflow: hidden;
  padding-top: var(--workspace-top, 56px);
  box-sizing: border-box;
  min-height: 0;
`;

export const MainContent = styled.div`
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
`;

