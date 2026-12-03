import { useEffect } from "react";
import { BrowserRouter as Router, Routes, Route, Navigate, useNavigate } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import { StatusBar, Style } from "@capacitor/status-bar";
import { ThemeProvider } from "./context/ThemeContext";
import { useTheme } from "./hooks/useTheme";
import { AuthProvider } from "./context/AuthContext";
import { useAuth } from "./hooks/useAuth";
import Login from "./pages/login";
import Register from "./pages/register";
import ForgotPassword from "./pages/ForgotPassword";
import ResetPassword from "./pages/ResetPassword";
import Dashboard from "./pages/dashboard";
import AddTrade from "./pages/addtrade";
import TradeHistory from "./pages/TradeHistory";
import Analytics from "./pages/Analytics";
import Performance from "./pages/Performance";
import Calendar from "./pages/Calendar";
import Charts from "./pages/Charts";
import Settings from "./pages/Settings";
import Home from "./pages/Home";
import LiveAnalysis from "./pages/liveAnalysis";
import News from "./pages/News";
import Notifications from "./pages/Notifications";
import MT5 from "./pages/MT5";
import Robot from "./pages/Robot";
import TradingView from "./pages/TradingView";
import AskAI from "./pages/AskAI";
import Guide from "./pages/Guide";
import TradingSession from "./pages/TradingSession";
import UpdateBanner from "./components/UpdateBanner";
import { wakeWordSupported, wakeStatus, startWake, onWake, onOpenConversation, syncWakeConfig } from "./utils/wakeWord";
import { onSpeechPrefsChange } from "./utils/speechPrefs";
import i18n from "./i18n";
import { refreshPushRegistration, autoSetupAndroidPush, initAndroidAlertDisplay } from "./utils/pushNotifications";

// Welcome and login pages for someone already logged in: go straight to
// the dashboard. The Android app always reopens at "/" (the welcome page,
// with its big Login buttons), which made a still-valid session look like
// the user had been logged out.
const GuestRoute = ({ children }) => {
  const { token } = useAuth();
  return token ? <Navigate to="/dashboard" replace /> : children;
};

const ProtectedRoute = ({ children }) => {
  const { token } = useAuth();
  return token ? children : <Navigate to="/login" />;
};

// Keeps the native status bar in sync with the in-app theme toggle.
function StatusBarSync() {
  const { theme } = useTheme();

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    StatusBar.setStyle({ style: theme === "dark" ? Style.Dark : Style.Light });
    StatusBar.setBackgroundColor({ color: theme === "dark" ? "#020617" : "#ffffff" });
  }, [theme]);

  return null;
}

// Keeps this device's push registration fresh while logged in, and opens
// the Notifications page when a native (Android) push alert is tapped --
// browser alerts handle their own taps in public/sw.js.
function PushSync() {
  const { token, headers } = useAuth();
  const navigate = useNavigate();

  // Browsers: refresh an existing subscription. Android app: WhatsApp-style
  // automatic setup (permission prompt once, channel, registration).
  useEffect(() => {
    if (!token) return;
    if (Capacitor.getPlatform() === "android") autoSetupAndroidPush(headers);
    else refreshPushRegistration(headers);
  }, [token, headers]);

  // Android: show alerts that arrive while the app is open, and open the
  // right screen when any alert is tapped.
  useEffect(() => {
    let cleanup = () => {};
    let cancelled = false;
    initAndroidAlertDisplay((url) => navigate(url)).then((fn) => {
      if (cancelled) fn(); else cleanup = fn;
    });
    return () => { cancelled = true; cleanup(); };
  }, [navigate]);

  return null;
}

// "Hey TradeMind" (Android app): switch the listener back on when the app
// opens (after a phone restart Android won't start it by itself), and open
// Ask AI with voice typing when the phrase is heard.
function WakeWordSync() {
  const navigate = useNavigate();
  const { token, user } = useAuth();

  // Keep the floating assistant's login, name and voice settings current.
  useEffect(() => { syncWakeConfig(); }, [token, user]);
  useEffect(() => {
    const onLang = () => setTimeout(syncWakeConfig, 0); // after <html lang> updates
    i18n.on("languageChanged", onLang);
    return () => i18n.off("languageChanged", onLang);
  }, []);
  useEffect(() => onSpeechPrefsChange(() => syncWakeConfig()), []);
  useEffect(() => onOpenConversation((id) => navigate(id ? `/ask-ai?conversation=${id}` : "/ask-ai")), [navigate]);

  useEffect(() => {
    if (!wakeWordSupported) return;
    wakeStatus().then((s) => { if (s?.enabled && !s.running) startWake().catch(() => {}); }).catch(() => {});
  }, []);

  useEffect(() => onWake(() => navigate(`/ask-ai?listen=${Date.now()}`)), [navigate]);

  return null;
}

function App() {
  return (
    <AuthProvider>
    <ThemeProvider>
      <StatusBarSync />
      <UpdateBanner />
      <Router>
        <PushSync />
        <WakeWordSync />
        <Routes>
          <Route path="/" element={<GuestRoute><Home /></GuestRoute>} />
          <Route path="/login" element={<GuestRoute><Login /></GuestRoute>} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
          <Route path="/add-trade" element={<ProtectedRoute><AddTrade /></ProtectedRoute>} />
          <Route path="/history" element={<ProtectedRoute><TradeHistory /></ProtectedRoute>} />
          <Route path="/analytics" element={<ProtectedRoute><Analytics /></ProtectedRoute>} />
          <Route path="/performance" element={<ProtectedRoute><Performance /></ProtectedRoute>} />
          <Route path="/live" element={<ProtectedRoute><LiveAnalysis /></ProtectedRoute>} />
          <Route path="/news" element={<ProtectedRoute><News /></ProtectedRoute>} />
          <Route path="/calendar" element={<ProtectedRoute><Calendar /></ProtectedRoute>} />
          <Route path="/notifications" element={<ProtectedRoute><Notifications /></ProtectedRoute>} />
          <Route path="/charts" element={<ProtectedRoute><Charts /></ProtectedRoute>} />
          <Route path="/settings" element={<ProtectedRoute><Settings /></ProtectedRoute>} />
          <Route path="/mt5" element={<ProtectedRoute><MT5 /></ProtectedRoute>} />
          <Route path="/robot" element={<ProtectedRoute><Robot /></ProtectedRoute>} />
          <Route path="/tradingview" element={<ProtectedRoute><TradingView /></ProtectedRoute>} />
          <Route path="/session" element={<ProtectedRoute><TradingSession /></ProtectedRoute>} />
          <Route path="/ask-ai" element={<ProtectedRoute><AskAI /></ProtectedRoute>} />
          <Route path="/guide" element={<ProtectedRoute><Guide /></ProtectedRoute>} />
        </Routes>
      </Router>
    </ThemeProvider>
    </AuthProvider>
  );
}

export default App;