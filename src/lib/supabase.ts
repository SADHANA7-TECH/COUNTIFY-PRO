import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let supabaseInstance: SupabaseClient | null = null;

export function isSupabaseConfigured(): boolean {
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
  const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  return !!(supabaseUrl && supabaseKey);
}

export function getSupabase(): SupabaseClient | null {
  if (!supabaseInstance) {
    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
    const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseKey) {
      return null;
    }

    supabaseInstance = createClient(supabaseUrl, supabaseKey);
  }
  return supabaseInstance;
}

// Export a proxy that handles missing configuration gracefully
export const supabase = new Proxy({} as SupabaseClient, {
  get: (target, prop) => {
    const instance = getSupabase();
    if (!instance) {
      // Return a dummy function for common methods to prevent crashes
      if (['from', 'channel', 'auth'].includes(prop as string)) {
        return () => ({
          select: () => ({ order: () => ({ limit: () => ({ execute: () => Promise.resolve({ data: null, error: null }) }) }) }),
          on: () => ({ subscribe: () => ({ unsubscribe: () => {} }) }),
          insert: () => ({ execute: () => Promise.resolve({ data: null, error: null }) }),
          unsubscribe: () => {},
        });
      }
      return undefined;
    }
    return (instance as any)[prop];
  }
});

export interface Student {
  id: string;
  name: string;
  email: string;
  face_encoding: number[];
  created_at: string;
}

export interface AttendanceRecord {
  id: string;
  student_id: string;
  timestamp: string;
  status: 'present' | 'absent';
  student?: {
    name: string;
  };
}

export interface OccupancyLog {
  id: string;
  count: number;
  timestamp: string;
}
