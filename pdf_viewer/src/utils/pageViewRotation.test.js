import {clientToPageView, pageViewToClient, rotateVector} from './pageViewRotation';

test.each([0, 90, 180, 270, -90, 13])('pointer coordinates round trip at %s degrees', angle => {
  const page = document.createElement('div');
  page.setAttribute('data-view-rotation', angle);
  const element = document.createElement('div');
  page.append(element);
  Object.defineProperties(element, {offsetWidth: {value: 800}, offsetHeight: {value: 1200}});
  const radians = angle * Math.PI / 180;
  const width = Math.abs(800 * Math.cos(radians)) + Math.abs(1200 * Math.sin(radians));
  const height = Math.abs(800 * Math.sin(radians)) + Math.abs(1200 * Math.cos(radians));
  element.getBoundingClientRect = () => ({left: 100, top: 50, width, height});
  for (const point of [{x: 0, y: 0}, {x: 800, y: 1200}, {x: 123, y: 456}]) {
    const client = pageViewToClient(element, point.x, point.y);
    const result = clientToPageView(element, client.x, client.y);
    expect(result.x).toBeCloseTo(point.x);
    expect(result.y).toBeCloseTo(point.y);
  }
});

test('moving down on a clockwise rotated page moves right in PDF coordinates', () => {
  const delta = rotateVector(0, 20, -90);
  expect(delta.x).toBeCloseTo(20);
  expect(delta.y).toBeCloseTo(0);
});
