import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { ProtectedRoute } from '@/components/layout/ProtectedRoute';
import { LoginPage } from '@/pages/LoginPage';
import { RegisterPage } from '@/pages/RegisterPage';
import { ProfilePage } from '@/pages/ProfilePage';
import { ResetPasswordPage } from '@/pages/ResetPasswordPage';
import { HomePage } from '@/pages/HomePage';
import { ArchivePage } from '@/pages/ArchivePage';
import { ChatPage } from '@/pages/ChatPage';
import { KinoPage } from '@/pages/KinoPage';
import { BussPage } from '@/pages/BussPage';
import { BryggeriPage } from '@/pages/BryggeriPage';
import { SpinPage } from '@/pages/SpinPage';
import { LampaPage } from '@/pages/LampaPage';
import { ArrangementerPage } from '@/pages/ArrangementerPage';
import { CalendarPage } from '@/pages/CalendarPage';
import { CommunityEventDetailPage } from '@/pages/CommunityEventDetailPage';
import { CommunityEventEditorPage } from '@/pages/CommunityEventEditorPage';
import { GalleriPage } from '@/pages/GalleriPage';
import { ValheimServerPage } from '@/pages/ValheimServerPage';
import { AlbumPage } from '@/pages/AlbumPage';
import { TournamentPage } from '@/pages/TournamentPage';
import { PigsPage } from '@/pages/PigsPage';
import { KrokodilPage } from '@/pages/KrokodilPage';
import { SitaterPage } from '@/pages/SitaterPage';
import { QuizPlayerPage } from '@/pages/QuizPlayerPage';
import { QuizHostPage } from '@/pages/QuizHostPage';
import { QuizSetupPage } from '@/pages/QuizSetupPage';
import { DevPage } from '@/pages/DevPage';
import { FeedPostPage } from '@/pages/FeedPostPage';
import { lazy, Suspense } from 'react';
const OlborsPage = lazy(() => import('@/pages/OlborsPage').then(module => ({ default: module.OlborsPage })));
const Chat2Page = lazy(() => import('@/pages/Chat2Page').then(module => ({ default: module.Chat2Page })));

export function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<div className="p-6">Laster …</div>}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/registrer" element={<RegisterPage />} />
          <Route path="/tilbakestill" element={<ResetPasswordPage />} />
          <Route path="/olbors/:eventId/kiosk" element={<OlborsPage kiosk />} />
          <Route element={<ProtectedRoute />}>
            <Route path="/" element={<HomePage />} />
            <Route path="/innlegg/:feedItemId" element={<FeedPostPage />} />
            <Route path="/chat" element={<ChatPage />} />
            <Route path="/chat2" element={<Chat2Page />} />
            <Route path="/kino" element={<KinoPage />} />
            <Route path="/valheim" element={<ValheimServerPage />} />
            <Route path="/buss" element={<BussPage />} />
            <Route path="/bryggeri" element={<BryggeriPage />} />
            <Route path="/olbors" element={<OlborsPage />} />
            <Route path="/olbors/:eventId" element={<OlborsPage />} />
            <Route path="/olbors/:eventId/beer/:beerId" element={<OlborsPage />} />
            <Route path="/olbors/:eventId/customer/:customerId" element={<OlborsPage />} />
            <Route path="/archive" element={<ArchivePage />} />
            <Route path="/spin" element={<SpinPage />} />
            <Route path="/lampa" element={<LampaPage />} />
            <Route path="/arrangementer" element={<ArrangementerPage />} />
            <Route path="/calendar" element={<CalendarPage />} />
            <Route path="/calender" element={<CalendarPage />} />
            <Route path="/arrangementer/ny" element={<CommunityEventEditorPage />} />
            <Route path="/arrangementer/:eventId/rediger" element={<CommunityEventEditorPage />} />
            <Route path="/arrangementer/:eventId" element={<CommunityEventDetailPage />} />
            <Route path="/galleri" element={<GalleriPage />} />
            <Route path="/galleri/album/:albumId" element={<AlbumPage />} />
            <Route path="/turnering" element={<TournamentPage />} />
            <Route path="/kast-grisene" element={<PigsPage />} />
            <Route path="/krokodil" element={<KrokodilPage />} />
            <Route path="/profil" element={<ProfilePage />} />
            <Route path="/profil/:uid" element={<ProfilePage />} />
            <Route path="/sitater" element={<SitaterPage />} />
            <Route path="/sitater/quiz" element={<QuizPlayerPage />} />
            <Route path="/sitater/quiz/vert" element={<QuizHostPage />} />
            <Route path="/sitater/quiz/oppsett" element={<QuizSetupPage />} />
            <Route path="/dev" element={<DevPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
