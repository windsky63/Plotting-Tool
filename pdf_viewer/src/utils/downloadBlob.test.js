import { downloadBlob } from './downloadBlob';

beforeEach(() => {
  jest.useFakeTimers();
  URL.createObjectURL = jest.fn(() => 'blob:download');
  URL.revokeObjectURL = jest.fn();
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('download uses an attached link, removes it and delays URL release for large files', () => {
  const blob = new Blob(['pdf']);
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
    expect(this.isConnected).toBe(true);
    expect(this.download).toBe('drawing.pdf');
  });
  downloadBlob(blob, 'drawing.pdf');
  expect(URL.createObjectURL).toHaveBeenCalledWith(blob);
  expect(document.querySelector('a')).toBeNull();
  jest.advanceTimersByTime(59999);
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:download');
});

test('failed download cleans its URL and anchor immediately and reports failure', () => {
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => { throw new Error('download failed'); });
  expect(() => downloadBlob(new Blob(['pdf']), 'drawing.pdf')).toThrow('download failed');
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:download');
  expect(document.querySelector('a')).toBeNull();
  expect(jest.getTimerCount()).toBe(0);
});
