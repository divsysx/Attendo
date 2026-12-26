import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import type { IsoDate, RolloverDecision } from './core';
import { AppProvider, useApp, type AppServices } from './ui/AppContext';
import { AppShell } from './ui/components/AppShell';
import { AuthCallbackPage, LoginPage } from './ui/pages/LoginAndCallback';
import { DashboardPage } from './ui/pages/DashboardPage';
import { TimetablePage } from './ui/pages/TimetablePage';
import { DayReviewPage } from './ui/pages/DayReviewPage';
import { TriagePage } from './ui/pages/TriagePage';
import { CourseDetailPage, CourseEditorPage, CoursesPage } from './ui/pages/CoursesAndDetailPages';
import { SeedPage } from './ui/pages/SeedPage';
import { CommunityPage, RoomsPage } from './ui/pages/RoomsAndCommunityPages';
import {
  AccountPage,
  BackupPage,
  DateListSettingsPage,
  SettingsPage,
  TargetsPage,
} from './ui/pages/SettingsPages';

function ProtectedShell({ children }: { children: React.ReactNode }) {
  const { auth } = useApp();

  if (auth.status === 'loading') {
    return (
      <main className="flex min-h-dvh-safe items-center justify-center bg-[var(--bg-canvas)] text-sm text-[var(--ink-muted)]">
        Loading…
      </main>
    );
  }

  if (auth.status === 'signed_out') {
    return <Navigate to="/login" replace />;
  }

  return <AppShell>{children}</AppShell>;
}

export function AttendoRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/auth/callback" element={<AuthCallbackPage />} />

      <Route
        path="/"
        element={
          <ProtectedShell>
            <DashboardPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/timetable"
        element={
          <ProtectedShell>
            <TimetablePage />
          </ProtectedShell>
        }
      />
      <Route
        path="/day/:date"
        element={
          <ProtectedShell>
            <DayReviewPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/triage"
        element={
          <ProtectedShell>
            <TriagePage />
          </ProtectedShell>
        }
      />
      <Route
        path="/courses"
        element={
          <ProtectedShell>
            <CoursesPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/courses/:id"
        element={
          <ProtectedShell>
            <CourseDetailPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/courses/:id/edit"
        element={
          <ProtectedShell>
            <CourseEditorPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/seed"
        element={
          <ProtectedShell>
            <SeedPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/rooms"
        element={
          <ProtectedShell>
            <RoomsPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/rooms/:room"
        element={
          <ProtectedShell>
            <RoomsPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/community"
        element={
          <ProtectedShell>
            <CommunityPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/settings"
        element={
          <ProtectedShell>
            <SettingsPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/targets"
        element={
          <ProtectedShell>
            <TargetsPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/holidays"
        element={
          <ProtectedShell>
            <DateListSettingsPage mode="holidays" />
          </ProtectedShell>
        }
      />
      <Route
        path="/working-saturdays"
        element={
          <ProtectedShell>
            <DateListSettingsPage mode="working-saturdays" />
          </ProtectedShell>
        }
      />
      <Route
        path="/backup"
        element={
          <ProtectedShell>
            <BackupPage />
          </ProtectedShell>
        }
      />
      <Route
        path="/account"
        element={
          <ProtectedShell>
            <AccountPage />
          </ProtectedShell>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export interface AttendoAppProps {
  readonly services?: AppServices;
  readonly todayOverride?: IsoDate;
  readonly nowOverride?: Date;
  readonly initialRolloverDecision?: RolloverDecision | null;
}

export function AttendoApp({
  services,
  todayOverride,
  nowOverride,
  initialRolloverDecision,
}: AttendoAppProps = {}) {
  return (
    <AppProvider
      services={services}
      todayOverride={todayOverride}
      nowOverride={nowOverride}
      initialRolloverDecision={initialRolloverDecision}
    >
      <AttendoRoutes />
    </AppProvider>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AttendoApp />
    </BrowserRouter>
  );
}
