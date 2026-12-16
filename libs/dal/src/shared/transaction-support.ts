const ILLEGAL_OPERATION_CODE = 20;
const STANDALONE_TRANSACTION_MESSAGE = 'Transaction numbers are only allowed on';

type MongoErrorLike = {
  code?: number;
  codeName?: string;
  message?: string;
  originalError?: unknown;
};

function isIllegalOperation(error: MongoErrorLike | null | undefined): boolean {
  if (!error) return false;

  return (
    error.codeName === 'IllegalOperation' ||
    error.code === ILLEGAL_OPERATION_CODE ||
    (typeof error.message === 'string' && error.message.includes(STANDALONE_TRANSACTION_MESSAGE))
  );
}

/**
 * True when a transaction failed because MongoDB is a standalone server (no replica set), which
 * is how the Narella deployment and the test suites run. The repositories then re-run the work
 * without a session.
 *
 * The server answers the first write of the transaction with code 20 IllegalOperation,
 * "Transaction numbers are only allowed on a replica set member or mongos". Up to mongodb driver
 * 6 that error reached the caller as is. Driver 7 (mongoose 9) re-throws every write that fails
 * with code 20 as a NEW MongoServerError, "This MongoDB deployment does not support retryable
 * writes. Please add retryWrites=false to your connection string.", which carries neither `code`
 * nor `codeName`; the server's error is on `originalError`. Both shapes are recognised here.
 */
export function isTransactionUnsupportedError(error: unknown): boolean {
  const candidate = error as MongoErrorLike | null | undefined;

  return isIllegalOperation(candidate) || isIllegalOperation(candidate?.originalError as MongoErrorLike | undefined);
}
