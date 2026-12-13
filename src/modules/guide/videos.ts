import data from './guide.json';

/** The list is produced together with the videos in public/videos (chapter times and spoken steps). */
export interface GuideVideo {
  title: string;
  file: string;
  seconds: number;
  chapters: { title: string; t: number; steps: string[] }[];
}
export type GuideId = keyof typeof data;
export const guide: Record<GuideId, GuideVideo> = data;

export const GUIDE_ORDER: GuideId[] = ['newuser', 'full', 'overview', 'superadmin', 'companyadmin', 'setup', 'hr', 'payroll', 'head', 'employee', 'public'];

export const minutes = (s: number) => `${Math.max(1, Math.round(s / 60))} min`;
