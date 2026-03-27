import React, { useState, useEffect, useRef, useCallback } from 'react';
import Webcam from 'react-webcam';
import { 
  Users, 
  UserPlus, 
  History, 
  LayoutDashboard, 
  Camera, 
  AlertCircle, 
  CheckCircle2, 
  Loader2,
  TrendingUp
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  LineChart, 
  Line, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  ResponsiveContainer,
  AreaChart,
  Area
} from 'recharts';
import { supabase, type Student, type AttendanceRecord, type OccupancyLog, isSupabaseConfigured } from './lib/supabase';
import { loadModels, getFaceDescriptor, compareDescriptors } from './lib/faceApi';
import { cn } from './lib/utils';

type Tab = 'dashboard' | 'attendance' | 'register' | 'history';

export default function App() {
  const [activeTab, setActiveTab] = useState<Tab>('dashboard');
  const [isModelsLoaded, setIsModelsLoaded] = useState(false);
  const [students, setStudents] = useState<Student[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [occupancyLogs, setOccupancyLogs] = useState<OccupancyLog[]>([]);
  const [currentOccupancy, setCurrentOccupancy] = useState(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [status, setStatus] = useState<{ type: 'success' | 'error' | 'info', message: string } | null>(null);

  const webcamRef = useRef<Webcam>(null);

  const [isSupabaseReady, setIsSupabaseReady] = useState(isSupabaseConfigured());

  // Load models and data
  useEffect(() => {
    const init = async () => {
      try {
        await loadModels();
        setIsModelsLoaded(true);
        if (isSupabaseReady) {
          fetchData();
        } else {
          setStatus({ 
            type: 'error', 
            message: 'Supabase configuration missing. Please set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in the Secrets panel.' 
          });
        }
      } catch (error) {
        console.error('Failed to initialize:', error);
        setStatus({ type: 'error', message: 'Failed to load AI models. Check your connection.' });
      }
    };
    init();

    // Poll occupancy from simulator
    const occupancyInterval = setInterval(async () => {
      try {
        const res = await fetch('/api/current-occupancy');
        if (!res.ok) {
          throw new Error(`HTTP error! status: ${res.status} - ${res.statusText}`);
        }
        const contentType = res.headers.get("content-type");
        if (!contentType || !contentType.includes("application/json")) {
          const text = await res.text();
          console.error('Expected JSON but got:', text.slice(0, 100));
          throw new TypeError("Oops, we haven't got JSON!");
        }
        const { count } = await res.json();
        setCurrentOccupancy(count);
        
        // Log to Supabase occasionally
        if (isSupabaseReady && Math.random() > 0.8) {
          await supabase.from('occupancy_logs').insert({ count, timestamp: new Date().toISOString() });
        }
      } catch (err) {
        console.error('Occupancy poll error:', err);
        if (err instanceof TypeError && err.message === 'Failed to fetch') {
          console.error('Network error: The server might be down or unreachable.');
        }
      }
    }, 5000);

    // Subscribe to real-time updates
    let occupancySubscription: any;
    let attendanceSubscription: any;

    if (isSupabaseReady) {
      occupancySubscription = supabase
        .channel('occupancy_logs')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'occupancy_logs' }, (payload) => {
          const newLog = payload.new as OccupancyLog;
          setOccupancyLogs(prev => [...prev.slice(-19), newLog]);
        })
        .subscribe();

      attendanceSubscription = supabase
        .channel('attendance')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'attendance' }, () => {
          fetchAttendance();
        })
        .subscribe();
    }

    return () => {
      clearInterval(occupancyInterval);
      if (occupancySubscription) occupancySubscription.unsubscribe();
      if (attendanceSubscription) attendanceSubscription.unsubscribe();
    };
  }, [isSupabaseReady]);

  const fetchData = async () => {
    await Promise.all([
      fetchStudents(),
      fetchAttendance(),
      fetchOccupancy()
    ]);
  };

  const fetchStudents = async () => {
    const { data } = await supabase.from('students').select('*');
    if (data) setStudents(data);
  };

  const fetchAttendance = async () => {
    const { data } = await supabase
      .from('attendance')
      .select('*, students(name)')
      .order('timestamp', { ascending: false })
      .limit(50);
    if (data) setAttendance(data);
  };

  const fetchOccupancy = async () => {
    const { data } = await supabase
      .from('occupancy_logs')
      .select('*')
      .order('timestamp', { ascending: false })
      .limit(20);
    if (data) {
      const reversed = [...data].reverse();
      setOccupancyLogs(reversed);
      if (reversed.length > 0) setCurrentOccupancy(reversed[reversed.length - 1].count);
    }
  };

  // Face Recognition Logic
  const handleAttendance = useCallback(async () => {
    if (!webcamRef.current || isProcessing || !isModelsLoaded) return;

    setIsProcessing(true);
    setStatus({ type: 'info', message: 'Scanning face...' });

    try {
      const imageSrc = webcamRef.current.getScreenshot();
      if (!imageSrc) throw new Error('Failed to capture image');

      const img = new Image();
      img.src = imageSrc;
      await new Promise(resolve => img.onload = resolve);

      const descriptor = await getFaceDescriptor(img);
      if (!descriptor) {
        setStatus({ type: 'error', message: 'No face detected. Please try again.' });
        return;
      }

      // Compare with stored students
      let bestMatch: Student | null = null;
      let minDistance = 0.6; // Threshold

      for (const student of students) {
        const distance = compareDescriptors(descriptor, student.face_encoding);
        if (distance < minDistance) {
          minDistance = distance;
          bestMatch = student;
        }
      }

      if (bestMatch) {
        // Log attendance
        const { error } = await supabase.from('attendance').insert({
          student_id: bestMatch.id,
          status: 'present',
          timestamp: new Date().toISOString()
        });

        if (error) throw error;
        setStatus({ type: 'success', message: `Attendance marked for ${bestMatch.name}!` });
      } else {
        setStatus({ 
          type: 'error', 
          message: 'Student not recognized. Please register first.' 
        });
        // Optionally switch to register tab after a delay or show a button
      }
    } catch (error) {
      console.error('Attendance error:', error);
      setStatus({ type: 'error', message: 'An error occurred during scanning.' });
    } finally {
      setIsProcessing(false);
      setTimeout(() => setStatus(null), 3000);
    }
  }, [students, isProcessing, isModelsLoaded]);

  // Registration Logic
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');

  const handleRegister = async () => {
    if (!isSupabaseReady) {
      setStatus({ type: 'error', message: 'Supabase not configured. Please set your keys in the Secrets panel.' });
      return;
    }
    if (!webcamRef.current || !regName || !regEmail) return;

    setIsProcessing(true);
    setStatus({ type: 'info', message: 'Capturing face encoding...' });

    try {
      const imageSrc = webcamRef.current.getScreenshot();
      if (!imageSrc) throw new Error('Failed to capture image');

      const img = new Image();
      img.src = imageSrc;
      await new Promise(resolve => img.onload = resolve);

      const descriptor = await getFaceDescriptor(img);
      if (!descriptor) {
        setStatus({ type: 'error', message: 'No face detected for registration.' });
        return;
      }

      const { error } = await supabase.from('students').insert({
        name: regName,
        email: regEmail,
        face_encoding: descriptor
      });

      if (error) throw error;

      setStatus({ type: 'success', message: `${regName} registered successfully!` });
      setRegName('');
      setRegEmail('');
      fetchStudents();
    } catch (error) {
      console.error('Registration error:', error);
      setStatus({ type: 'error', message: 'Failed to register student.' });
    } finally {
      setIsProcessing(false);
      setTimeout(() => setStatus(null), 3000);
    }
  };

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white font-sans selection:bg-orange-500/30">
      {/* Navigation */}
      <nav className="fixed left-0 top-0 h-full w-20 bg-[#111] border-r border-white/5 flex flex-col items-center py-8 gap-8 z-50">
        <div className="w-12 h-12 bg-orange-500 rounded-xl flex items-center justify-center mb-4 shadow-lg shadow-orange-500/20">
          <TrendingUp className="text-black w-6 h-6" />
        </div>
        
        <NavButton active={activeTab === 'dashboard'} onClick={() => setActiveTab('dashboard')} icon={<LayoutDashboard />} label="Dashboard" />
        <NavButton active={activeTab === 'attendance'} onClick={() => setActiveTab('attendance')} icon={<Camera />} label="Attendance" />
        <NavButton active={activeTab === 'register'} onClick={() => setActiveTab('register')} icon={<UserPlus />} label="Register" />
        <NavButton active={activeTab === 'history'} onClick={() => setActiveTab('history')} icon={<History />} label="History" />
      </nav>

      {/* Main Content */}
      <main className="pl-20 min-h-screen">
        <div className="max-w-7xl mx-auto p-8 lg:p-12">
          
          {/* Header */}
          <header className="mb-12 flex justify-between items-end">
            <div>
              <h1 className="text-4xl font-bold tracking-tight mb-2">
                {activeTab.charAt(0).toUpperCase() + activeTab.slice(1)}
              </h1>
              <p className="text-white/40 text-sm uppercase tracking-widest font-mono">
                AI Attendance & Occupancy System
              </p>
            </div>
            <div className="text-right">
              <p className="text-xs text-white/30 uppercase tracking-widest mb-1">System Status</p>
              <div className="flex items-center gap-2">
                <div className={cn("w-2 h-2 rounded-full", isModelsLoaded ? "bg-green-500 animate-pulse" : "bg-red-500")} />
                <span className="text-sm font-medium">{isModelsLoaded ? "Online" : "Initializing..."}</span>
              </div>
            </div>
          </header>

          {/* Status Toast */}
          <AnimatePresence>
            {status && (
              <motion.div 
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 20 }}
                className={cn(
                  "fixed bottom-8 right-8 px-6 py-4 rounded-2xl flex items-center gap-4 z-[100] shadow-2xl backdrop-blur-xl border",
                  status.type === 'success' ? "bg-green-500/10 border-green-500/20 text-green-400" :
                  status.type === 'error' ? "bg-red-500/10 border-red-500/20 text-red-400" :
                  "bg-blue-500/10 border-blue-500/20 text-blue-400"
                )}
              >
                {status.type === 'success' ? <CheckCircle2 className="w-5 h-5" /> : 
                 status.type === 'error' ? <AlertCircle className="w-5 h-5" /> : 
                 <Loader2 className="w-5 h-5 animate-spin" />}
                <span className="font-medium">{status.message}</span>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Tab Content */}
          <div className="grid grid-cols-1 gap-8">
            {activeTab === 'dashboard' && (
              <div className="space-y-8">
                {/* Stats Grid */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  <StatCard label="Live Occupancy" value={currentOccupancy} icon={<Users />} color="orange" />
                  <StatCard label="Today's Attendance" value={attendance.length} icon={<CheckCircle2 />} color="green" />
                  <StatCard label="Registered Students" value={students.length} icon={<UserPlus />} color="blue" />
                </div>

                {/* Quick Actions */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <button 
                    onClick={() => setActiveTab('attendance')}
                    className="bg-orange-500 hover:bg-orange-600 text-black font-bold py-6 rounded-3xl flex items-center justify-center gap-3 transition-all shadow-lg shadow-orange-500/20 group"
                  >
                    <Camera className="w-6 h-6 group-hover:scale-110 transition-transform" />
                    <span className="text-lg">Take Attendance</span>
                  </button>
                  <button 
                    onClick={() => setActiveTab('register')}
                    className="bg-white hover:bg-white/90 text-black font-bold py-6 rounded-3xl flex items-center justify-center gap-3 transition-all shadow-lg shadow-white/10 group"
                  >
                    <UserPlus className="w-6 h-6 group-hover:scale-110 transition-transform" />
                    <span className="text-lg">Register New Student</span>
                  </button>
                </div>

                {/* Charts */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                  <div className="bg-[#111] p-8 rounded-3xl border border-white/5">
                    <h3 className="text-lg font-semibold mb-8 flex items-center gap-3">
                      <TrendingUp className="w-5 h-5 text-orange-500" />
                      Occupancy Trend
                    </h3>
                    <div className="h-[300px]">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={occupancyLogs}>
                          <defs>
                            <linearGradient id="colorCount" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#f97316" stopOpacity={0.3}/>
                              <stop offset="95%" stopColor="#f97316" stopOpacity={0}/>
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke="#222" vertical={false} />
                          <XAxis dataKey="timestamp" hide />
                          <YAxis stroke="#444" fontSize={12} />
                          <Tooltip 
                            contentStyle={{ backgroundColor: '#111', border: '1px solid #333', borderRadius: '12px' }}
                            itemStyle={{ color: '#f97316' }}
                          />
                          <Area type="monotone" dataKey="count" stroke="#f97316" fillOpacity={1} fill="url(#colorCount)" strokeWidth={2} />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="bg-[#111] p-8 rounded-3xl border border-white/5">
                    <h3 className="text-lg font-semibold mb-8 flex items-center gap-3">
                      <History className="w-5 h-5 text-blue-500" />
                      Recent Activity
                    </h3>
                    <div className="space-y-4">
                      {attendance.slice(0, 6).map((record) => (
                        <div key={record.id} className="flex items-center justify-between p-4 bg-white/5 rounded-2xl border border-white/5">
                          <div className="flex items-center gap-4">
                            <div className="w-10 h-10 bg-blue-500/10 rounded-full flex items-center justify-center text-blue-500">
                              <Users className="w-5 h-5" />
                            </div>
                            <div>
                              <p className="font-medium">{record.student?.name || 'Unknown'}</p>
                              <p className="text-xs text-white/40">{new Date(record.timestamp).toLocaleTimeString()}</p>
                            </div>
                          </div>
                          <span className="text-xs font-mono text-green-500 bg-green-500/10 px-3 py-1 rounded-full uppercase tracking-wider">
                            Present
                          </span>
                        </div>
                      ))}
                      {attendance.length === 0 && (
                        <div className="text-center py-12 text-white/20 italic">No activity yet today</div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'attendance' && (
              <div className="max-w-2xl mx-auto w-full">
                <div className="bg-[#111] p-8 rounded-3xl border border-white/5 overflow-hidden">
                  <div className="relative aspect-video bg-black rounded-2xl overflow-hidden mb-8 border border-white/10">
                    <Webcam
                      audio={false}
                      ref={webcamRef}
                      screenshotFormat="image/jpeg"
                      className="w-full h-full object-cover"
                      mirrored={true}
                      disablePictureInPicture={true}
                      forceScreenshotSourceSize={false}
                      imageSmoothing={true}
                      videoConstraints={{ facingMode: "user" }}
                      onUserMedia={() => {}}
                      onUserMediaError={() => {}}
                      screenshotQuality={0.92}
                    />
                    <div className="absolute inset-0 border-2 border-orange-500/30 pointer-events-none">
                      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-64 h-64 border-2 border-orange-500 rounded-full opacity-50" />
                    </div>
                  </div>
                  
                  <button
                    onClick={handleAttendance}
                    disabled={isProcessing || !isModelsLoaded}
                    className="w-full py-6 bg-orange-500 hover:bg-orange-600 disabled:bg-white/10 disabled:text-white/20 text-black font-bold rounded-2xl transition-all flex items-center justify-center gap-3 text-lg shadow-xl shadow-orange-500/20"
                  >
                    {isProcessing ? <Loader2 className="animate-spin" /> : <Camera />}
                    {isProcessing ? "Processing..." : "Scan Face for Attendance"}
                  </button>
                </div>
              </div>
            )}

            {activeTab === 'register' && (
              <div className="max-w-4xl mx-auto w-full grid grid-cols-1 md:grid-cols-2 gap-8">
                <div className="bg-[#111] p-8 rounded-3xl border border-white/5">
                  <h3 className="text-xl font-semibold mb-8">Student Details</h3>
                  <div className="space-y-6">
                    <div>
                      <label className="block text-xs uppercase tracking-widest text-white/40 mb-2 font-mono">Full Name</label>
                      <input 
                        type="text" 
                        value={regName}
                        onChange={(e) => setRegName(e.target.value)}
                        className="w-full bg-white/5 border border-white/10 rounded-2xl px-6 py-4 focus:outline-none focus:border-orange-500 transition-colors"
                        placeholder="John Doe"
                      />
                    </div>
                    <div>
                      <label className="block text-xs uppercase tracking-widest text-white/40 mb-2 font-mono">Email Address</label>
                      <input 
                        type="email" 
                        value={regEmail}
                        onChange={(e) => setRegEmail(e.target.value)}
                        className="w-full bg-white/5 border border-white/10 rounded-2xl px-6 py-4 focus:outline-none focus:border-orange-500 transition-colors"
                        placeholder="john@example.com"
                      />
                    </div>
                    <div className="pt-4">
                      <button
                        onClick={handleRegister}
                        disabled={isProcessing || !regName || !regEmail}
                        className="w-full py-6 bg-white text-black font-bold rounded-2xl hover:bg-white/90 disabled:bg-white/10 disabled:text-white/20 transition-all flex items-center justify-center gap-3"
                      >
                        {isProcessing ? <Loader2 className="animate-spin" /> : <UserPlus />}
                        Register Student
                      </button>
                    </div>
                  </div>
                </div>

                <div className="bg-[#111] p-8 rounded-3xl border border-white/5">
                  <h3 className="text-xl font-semibold mb-8">Face Capture</h3>
                  <div className="aspect-square bg-black rounded-2xl overflow-hidden border border-white/10">
                    <Webcam
                      audio={false}
                      ref={webcamRef}
                      screenshotFormat="image/jpeg"
                      className="w-full h-full object-cover"
                      mirrored={true}
                      disablePictureInPicture={true}
                      forceScreenshotSourceSize={false}
                      imageSmoothing={true}
                      videoConstraints={{ facingMode: "user" }}
                      onUserMedia={() => {}}
                      onUserMediaError={() => {}}
                      screenshotQuality={0.92}
                    />
                  </div>
                  <p className="mt-4 text-sm text-white/40 text-center italic">
                    Ensure your face is clearly visible and well-lit.
                  </p>
                </div>
              </div>
            )}

            {activeTab === 'history' && (
              <div className="space-y-12">
                {/* Registered Students Section */}
                <div className="space-y-6">
                  <div className="flex justify-between items-center">
                    <h3 className="text-xl font-semibold flex items-center gap-3">
                      <UserPlus className="w-5 h-5 text-blue-500" />
                      Registered Students
                    </h3>
                    <span className="text-xs font-mono text-white/30 uppercase tracking-widest bg-white/5 px-4 py-2 rounded-full border border-white/5">
                      Total: {students.length}
                    </span>
                  </div>
                  <div className="bg-[#111] rounded-3xl border border-white/5 overflow-hidden">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-white/5">
                          <th className="p-6 text-xs uppercase tracking-widest text-white/40 font-mono">Student Name</th>
                          <th className="p-6 text-xs uppercase tracking-widest text-white/40 font-mono">Email Address</th>
                          <th className="p-6 text-xs uppercase tracking-widest text-white/40 font-mono">Registration Date</th>
                        </tr>
                      </thead>
                      <tbody>
                        {students.map((student) => (
                          <tr key={student.id} className="border-b border-white/5 hover:bg-white/[0.02] transition-colors">
                            <td className="p-6">
                              <div className="flex items-center gap-4">
                                <div className="w-10 h-10 bg-blue-500/10 rounded-full flex items-center justify-center text-blue-500">
                                  <Users className="w-5 h-5" />
                                </div>
                                <span className="font-medium">{student.name}</span>
                              </div>
                            </td>
                            <td className="p-6 text-white/60">
                              {student.email}
                            </td>
                            <td className="p-6 text-white/40 font-mono text-sm">
                              {student.created_at ? new Date(student.created_at).toLocaleDateString() : 'N/A'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {students.length === 0 && (
                      <div className="text-center py-12 text-white/20 italic">No students registered yet</div>
                    )}
                  </div>
                </div>

                {/* Attendance Logs Section */}
                <div className="space-y-6">
                  <div className="flex justify-between items-center">
                    <h3 className="text-xl font-semibold flex items-center gap-3">
                      <History className="w-5 h-5 text-orange-500" />
                      Attendance Logs
                    </h3>
                  </div>
                  <div className="bg-[#111] rounded-3xl border border-white/5 overflow-hidden">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-white/5">
                          <th className="p-6 text-xs uppercase tracking-widest text-white/40 font-mono">Student</th>
                          <th className="p-6 text-xs uppercase tracking-widest text-white/40 font-mono">Status</th>
                          <th className="p-6 text-xs uppercase tracking-widest text-white/40 font-mono">Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {attendance.map((record) => (
                          <tr key={record.id} className="border-b border-white/5 hover:bg-white/[0.02] transition-colors">
                            <td className="p-6">
                              <div className="flex items-center gap-4">
                                <div className="w-10 h-10 bg-white/5 rounded-full flex items-center justify-center text-white/40">
                                  <Users className="w-5 h-5" />
                                </div>
                                <span className="font-medium">{record.student?.name || 'Unknown'}</span>
                              </div>
                            </td>
                            <td className="p-6">
                              <span className="text-xs font-mono text-green-500 bg-green-500/10 px-3 py-1 rounded-full uppercase tracking-wider">
                                {record.status}
                              </span>
                            </td>
                            <td className="p-6 text-white/40 font-mono text-sm">
                              {new Date(record.timestamp).toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {attendance.length === 0 && (
                      <div className="text-center py-24 text-white/20 italic">No attendance records found</div>
                    )}
                  </div>
                </div>
              </div>
            )}
        </div>
      </div>
    </main>
  </div>
);
}

function NavButton({ active, onClick, icon, label }: { active: boolean, onClick: () => void, icon: React.ReactNode, label: string }) {
  return (
    <button 
      onClick={onClick}
      className={cn(
        "relative group p-4 rounded-2xl transition-all duration-300",
        active ? "bg-orange-500 text-black" : "text-white/40 hover:text-white hover:bg-white/5"
      )}
    >
      {icon}
      <span className="absolute left-full ml-4 px-3 py-2 bg-[#222] text-white text-xs rounded-lg opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity whitespace-nowrap z-[60] border border-white/10">
        {label}
      </span>
    </button>
  );
}

function StatCard({ label, value, icon, color }: { label: string, value: number | string, icon: React.ReactNode, color: 'orange' | 'green' | 'blue' }) {
  const colors = {
    orange: "text-orange-500 bg-orange-500/10 border-orange-500/20",
    green: "text-green-500 bg-green-500/10 border-green-500/20",
    blue: "text-blue-500 bg-blue-500/10 border-blue-500/20"
  };

  return (
    <div className="bg-[#111] p-8 rounded-3xl border border-white/5 flex items-center justify-between group hover:border-white/10 transition-colors">
      <div>
        <p className="text-xs uppercase tracking-widest text-white/30 mb-2 font-mono">{label}</p>
        <p className="text-4xl font-bold tracking-tight">{value}</p>
      </div>
      <div className={cn("w-14 h-14 rounded-2xl flex items-center justify-center border transition-transform group-hover:scale-110", colors[color])}>
        {icon}
      </div>
    </div>
  );
}
