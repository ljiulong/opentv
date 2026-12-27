export class SkillStoreError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'SkillStoreError';
    this.code = code;
    this.statusCode = statusCode;
  }
}
