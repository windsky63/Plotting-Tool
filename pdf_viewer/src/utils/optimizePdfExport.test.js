import {optimizePdfExport} from './optimizePdfExport';

const original = new Blob(['original file']);
const jsonHeaders = {get: () => 'application/json; charset=utf-8'};
const health = {ok: true, headers: jsonHeaders, json: async () => ({available: true, maxBytes: 1000})};
test('legacy size limit does not prevent uploading the PDF', async () => {
  const fetchImpl = jest.fn()
    .mockResolvedValueOnce({ok: true, headers: jsonHeaders, json: async () => ({available: true, maxBytes: 1})})
    .mockResolvedValueOnce({status: 204});
  const result = await optimizePdfExport(original, {fetchImpl});
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(fetchImpl.mock.calls[1][1].body).toBe(original);
  expect(result).toEqual({blob: original, optimized: false, unchanged: true});
});
test('HTML fallback is reported as a deployment problem without parsing or uploading', async () => {
  const json = jest.fn();
  const fetchImpl = jest.fn().mockResolvedValue({ok: true,
    headers: {get: () => 'text/html; charset=utf-8'}, json});
  const result = await optimizePdfExport(original, {fetchImpl});
  expect(result.blob).toBe(original);
  expect(result.optimized).toBe(false);
  expect(result.warning).toContain('更新并重启生产服务');
  expect(json).not.toHaveBeenCalled();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
test.each([null, {}, {available: 'true'}])('invalid health response preserves input: %p', async value => {
  const fetchImpl = jest.fn().mockResolvedValue({ok: true, headers: jsonHeaders, json: async () => value});
  const result = await optimizePdfExport(original, {fetchImpl});
  expect(result.blob).toBe(original);
  expect(result.warning).toBe('PDF 优化接口返回格式异常');
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
test('malformed JSON has a readable warning', async () => {
  const fetchImpl = jest.fn().mockResolvedValue({ok: true, headers: jsonHeaders,
    json: async () => {throw new SyntaxError('Unexpected token');}});
  const result = await optimizePdfExport(original, {fetchImpl});
  expect(result.blob).toBe(original);
  expect(result.warning).toBe('PDF 优化接口返回了无效的 JSON');
});
test('unavailable service preserves exact input without uploading it', async () => {
  const fetchImpl = jest.fn(async () => ({ok: false}));
  const result = await optimizePdfExport(original, {fetchImpl});
  expect(result.blob).toBe(original); expect(result.warning).toBeTruthy(); expect(fetchImpl).toHaveBeenCalledTimes(1);
});
test('failed validation preserves input', async () => {
  const fetchImpl = jest.fn().mockResolvedValueOnce(health).mockResolvedValueOnce({ok: false, status: 422});
  expect((await optimizePdfExport(original, {fetchImpl})).blob).toBe(original);
});
test('server diagnostics go to console while the UI warning stays generic', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  const diagnostic = {requestId: 'probe', exitCode: 1, stderr: 'cannot find object in xref (131 0 R)'};
  const fetchImpl = jest.fn().mockResolvedValueOnce(health).mockResolvedValueOnce({
    ok: false, status: 422, headers: jsonHeaders,
    json: async () => ({error: 'PDF optimization unavailable; use original export', diagnostic})
  });
  try {
    const result = await optimizePdfExport(original, {fetchImpl});
    expect(result.blob).toBe(original);
    expect(result.warning).toBe('优化或完整性校验未通过');
    expect(log).toHaveBeenCalledWith('[PDF导出优化失败]', expect.objectContaining({status: 422, diagnostic}));
  } finally {log.mockRestore();}
});
test('malformed diagnostic response still preserves the original and generic warning', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  const fetchImpl = jest.fn().mockResolvedValueOnce(health).mockResolvedValueOnce({
    ok: false, status: 422, headers: jsonHeaders, json: async () => {throw Error('bad response');}
  });
  try {
    const result = await optimizePdfExport(original, {fetchImpl});
    expect(result.blob).toBe(original);
    expect(result.warning).toBe('优化或完整性校验未通过');
    expect(log).toHaveBeenCalledWith('[PDF导出优化失败]', {status: 422});
  } finally {log.mockRestore();}
});
test('successful rewrite uses smaller PDF and no-gain response preserves original', async () => {
  const smaller = new Blob(['%PDF']);
  const fetchImpl = jest.fn().mockResolvedValueOnce(health).mockResolvedValueOnce({ok: true, status: 200,
    headers: {get: () => 'application/pdf'}, blob: async () => smaller});
  expect((await optimizePdfExport(original, {fetchImpl})).blob).toBe(smaller);
  fetchImpl.mockResolvedValueOnce(health).mockResolvedValueOnce({status: 204});
  expect((await optimizePdfExport(original, {fetchImpl})).blob).toBe(original);
});
