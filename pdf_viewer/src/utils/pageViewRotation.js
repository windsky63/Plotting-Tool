export const normalizeViewRotation = angle => ((Number(angle) || 0) % 360 + 360) % 360;

export const getViewRotation = element => Number(
  element?.closest?.('[data-view-rotation]')?.getAttribute('data-view-rotation') || 0
);

export const rotateVector = (x, y, angle) => {
  const radians = angle * Math.PI / 180;
  return {x: x * Math.cos(radians) - y * Math.sin(radians),
    y: x * Math.sin(radians) + y * Math.cos(radians)};
};

export const getUnrotatedSize = element => {
  const rect = element.getBoundingClientRect();
  if (!getViewRotation(element)) return {width: rect.width, height: rect.height};
  return {width: element.offsetWidth || element.clientWidth || parseFloat(getComputedStyle(element).width) || rect.height,
    height: element.offsetHeight || element.clientHeight || parseFloat(getComputedStyle(element).height) || rect.width};
};

// CSS rotation changes the bounding rectangle, but stored annotation coordinates
// must remain in the original page axes. Both transforms use the element center.
export const clientToPageView = (element, clientX, clientY) => {
  const rect = element.getBoundingClientRect();
  const angle = getViewRotation(element);
  if (!angle) return {x: clientX - rect.left, y: clientY - rect.top};
  const size = getUnrotatedSize(element);
  const point = rotateVector(clientX - rect.left - rect.width / 2,
    clientY - rect.top - rect.height / 2, -angle);
  return {x: point.x + size.width / 2, y: point.y + size.height / 2};
};

export const pageViewToClient = (element, x, y) => {
  const rect = element.getBoundingClientRect();
  const size = getUnrotatedSize(element);
  const point = rotateVector(x - size.width / 2, y - size.height / 2, getViewRotation(element));
  return {x: rect.left + rect.width / 2 + point.x, y: rect.top + rect.height / 2 + point.y};
};
