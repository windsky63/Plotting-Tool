import { getSquareLeaderConnection } from './squareLeaderConnection';

export function calculateAnnotationConnectionPoint(annotation, shapeType, shapeSize) {
  if (!annotation.hasLeaderLine) return null;
  
  const dx = annotation.endX - annotation.startX;
  const dy = annotation.endY - annotation.startY;
  const length = Math.sqrt(dx * dx + dy * dy);
  
  if (length === 0) return { connectionX: annotation.endX, connectionY: annotation.endY };
  
  const unitX = dx / length;
  const unitY = dy / length;
  
  let connectionX, connectionY;
  
  switch (shapeType) {
    case 'circle':
    case 'split-circle':
    case 'shop-weld': // 车间焊缝使用圆形的连接逻辑
      connectionX = annotation.endX - unitX * shapeSize;
      connectionY = annotation.endY - unitY * shapeSize;
      break;
      
    case 'diamond':
    case 'field-weld': // 现场焊缝使用菱形的连接逻辑
      const vertices = [
        { x: annotation.endX, y: annotation.endY - shapeSize },
        { x: annotation.endX + shapeSize, y: annotation.endY },
        { x: annotation.endX, y: annotation.endY + shapeSize },
        { x: annotation.endX - shapeSize, y: annotation.endY }
      ];
      
      let closestVertex = vertices[0];
      let minDistance = Infinity;
      
      vertices.forEach(vertex => {
        const distanceToStart = Math.sqrt(
          Math.pow(vertex.x - annotation.startX, 2) + 
          Math.pow(vertex.y - annotation.startY, 2)
        );
        if (distanceToStart < minDistance) {
          minDistance = distanceToStart;
          closestVertex = vertex;
        }
      });
      
      connectionX = closestVertex.x;
      connectionY = closestVertex.y;
      break;
      
    case 'rectangle':
      ({ connectionX, connectionY } = getSquareLeaderConnection(annotation, shapeSize));
      break;

    case 'text-rectangle':
    case 'pipe-tag': {
      const tagWidth = shapeSize?.width || 130;
      const tagHeight = shapeSize?.height || 23;
      const angle = (Number(annotation.rotation) || 0) * Math.PI / 180;
      const toStartX = annotation.startX - annotation.endX;
      const toStartY = annotation.startY - annotation.endY;
      const localX = toStartX * Math.cos(-angle) - toStartY * Math.sin(-angle);
      const localY = toStartX * Math.sin(-angle) + toStartY * Math.cos(-angle);
      const localLength = Math.sqrt(localX * localX + localY * localY);
      if (!localLength) {
        connectionX = annotation.endX;
        connectionY = annotation.endY;
        break;
      }
      const localUnitX = localX / localLength;
      const localUnitY = localY / localLength;
      const tx = Math.abs(localUnitX) > 0.0001 ? (tagWidth / 2) / Math.abs(localUnitX) : Infinity;
      const ty = Math.abs(localUnitY) > 0.0001 ? (tagHeight / 2) / Math.abs(localUnitY) : Infinity;
      const t = Math.min(tx, ty);
      const hitX = localUnitX * t;
      const hitY = localUnitY * t;
      connectionX = annotation.endX + hitX * Math.cos(angle) - hitY * Math.sin(angle);
      connectionY = annotation.endY + hitX * Math.sin(angle) + hitY * Math.cos(angle);
      break;
    }
      
    default:
      connectionX = annotation.endX - unitX * shapeSize;
      connectionY = annotation.endY - unitY * shapeSize;
  }
  
  return { connectionX, connectionY };
};

