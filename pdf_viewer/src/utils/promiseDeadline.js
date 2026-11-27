// Bound the wait without claiming to cancel the underlying storage operation.
// Keep rejection handlers attached after a timeout to consume late failures.
export function withDeadline(promise, timeoutMs, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error(message);
      error.code = 'DEADLINE_EXCEEDED';
      reject(error);
    }, timeoutMs);
    Promise.resolve(promise).then(value => {
      clearTimeout(timer);
      resolve(value);
    }, error => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
