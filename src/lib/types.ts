export type Lang = 'ar' | 'en';

export type FieldType =
  | 'text'
  | 'email'
  | 'tel'
  | 'url'
  | 'textarea'
  | 'select'
  | 'radio'
  | 'checkbox';

export interface BiText {
  ar: string;
  en: string;
}

export interface QuestionOption {
  value: string;
  label: BiText;
  hint?: BiText;
}

export interface QuestionCondition {
  field: string;
  includes?: string[];
  equals?: string[];
}

export interface Question {
  id: string;
  type: FieldType;
  label: BiText;
  placeholder?: BiText;
  help?: BiText;
  required?: boolean;
  options?: QuestionOption[];
  maxSelect?: number;
  rows?: number;
  wide?: boolean;
  showWhen?: QuestionCondition;
}

export interface Section {
  id: string;
  code: string;
  title: BiText;
  subtitle: BiText;
  icon: string;
  showWhen?: QuestionCondition;
  includeLogoLab?: boolean;
  questions: Question[];
}

export interface LogoSwatch {
  hex: string;
  pct: number;
  contrastOnLight: number;
  contrastOnDark: number;
}

export interface LogoAnalysis {
  fileName: string;
  fileType: string;
  fileSizeKb: number;
  width: number;
  height: number;
  previewDataUrl: string;
  swatches: LogoSwatch[];
}

export type AnswerValue = string | string[];

export type FormAnswers = Record<string, AnswerValue>;

export interface BriefMeta {
  reference: string;
  submittedAt: string;
  language: Lang;
  sourceUrl: string;
  userAgent: string;
}

export interface IntakePayload {
  schemaVersion: '1.0.0';
  provider: 'DJET Systems';
  meta: BriefMeta;
  answers: FormAnswers;
  logoAnalysis: Omit<LogoAnalysis, 'previewDataUrl'> | null;
}
