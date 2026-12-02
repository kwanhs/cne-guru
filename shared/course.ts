export interface ParticipantStatus {
  name: string;
  numbers?: string[];
  email: string;
  paid: boolean;
  evaluated: boolean;
  issued: boolean;
}

export interface Participant extends ParticipantStatus {
  minutes: number | null;
  learnerId?: string;
  attendanceSource?: string;
  category?: string;
  response?: Record<string, string>;
}

export interface CourseDetails {
  course: string;
  date: string;
  duration: number;
  description?: string;
  providerCode?: string;
  courseCode?: string;
  providerName?: string;
  officer?: string;
  position?: string;
  creditHours?: number;
  issueDate?: string;
  stage: number;
  instructions: string;
  zoom?: string;
  streamPlayer?: string;
}

export interface Course extends CourseDetails {
  people: Participant[];
  report?: {
    file: string;
    at: string;
    matched: number;
    skipped: number;
  } | null;
}

export interface SavedCourse {
  revision: number;
  course: Course;
}

export interface LearnerView extends CourseDetails {
  email: string;
  person: ParticipantStatus | null;
}
