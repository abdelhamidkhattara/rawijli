import { Navigate, Outlet, Route, Routes, useParams } from "react-router-dom";
import { AppShell } from "@/components/shell";
import { useAuth } from "@/state/auth";
import { LandingPage } from "@/pages/public/landing";
import { LoginPage, RegisterPage } from "@/pages/public/auth";
import { PricingPage } from "@/pages/public/pricing";
import { DirectoryPage, PublicProfilePage } from "@/pages/public/directory";
import { OwnerOverview } from "@/pages/owner/overview";
import { AdsManagerPage } from "@/pages/owner/ads";
import { ConnectionsPage } from "@/pages/owner/connections";
import { CopilotPage } from "@/pages/owner/copilot";
import { MarketplacePage, HireProfilePage } from "@/pages/owner/marketplace";
import { JobsPage } from "@/pages/owner/jobs";
import { TeamPage } from "@/pages/owner/team";
import { ApprovalsPage } from "@/pages/owner/approvals";
import { MessagesPage } from "@/pages/messages";
import { FreelancerDesk } from "@/pages/freelancer/desk";
import { FreelancerJobs } from "@/pages/freelancer/jobs";
import { FreelancerContracts, FreelancerDeliverables, FreelancerProfile } from "@/pages/freelancer/rest";
import { AdminDisputes, AdminHome, AdminUsers, AdminVetting } from "@/pages/admin";
import type { Role } from "@/types";

function Guard({ role }: { role: Role }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== role) return <Navigate to={user.role === "owner" ? "/app" : user.role === "freelancer" ? "/pro" : "/admin"} replace />;
  return <Outlet />;
}

function PublicFreelancer() {
  const { id } = useParams();
  return <PublicProfilePage id={id!} />;
}

export function App() {
  const { ready } = useAuth();
  if (!ready) {
    return (
      <div className="grid min-h-screen place-items-center bg-background">
        <p className="text-sm text-muted-foreground">Loading workspace…</p>
      </div>
    );
  }
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/pricing" element={<PricingPage />} />
      <Route path="/freelancers" element={<DirectoryPage />} />
      <Route path="/freelancers/:id" element={<PublicFreelancer />} />

      <Route element={<Guard role="owner" />}>
        <Route element={<AppShell role="owner" />}>
          <Route path="/app" element={<OwnerOverview />} />
          <Route path="/app/ads" element={<AdsManagerPage />} />
          <Route path="/app/copilot" element={<CopilotPage />} />
          <Route path="/app/connections" element={<ConnectionsPage />} />
          <Route path="/app/marketplace" element={<MarketplacePage />} />
          <Route path="/app/marketplace/:id" element={<HireProfilePage />} />
          <Route path="/app/jobs" element={<JobsPage />} />
          <Route path="/app/team" element={<TeamPage />} />
          <Route path="/app/approvals" element={<ApprovalsPage />} />
          <Route path="/app/messages" element={<MessagesPage />} />
        </Route>
      </Route>

      <Route element={<Guard role="freelancer" />}>
        <Route element={<AppShell role="freelancer" />}>
          <Route path="/pro" element={<FreelancerDesk />} />
          <Route path="/pro/jobs" element={<FreelancerJobs />} />
          <Route path="/pro/contracts" element={<FreelancerContracts />} />
          <Route path="/pro/profile" element={<FreelancerProfile />} />
          <Route path="/pro/deliverables" element={<FreelancerDeliverables />} />
          <Route path="/pro/messages" element={<MessagesPage />} />
        </Route>
      </Route>

      <Route element={<Guard role="admin" />}>
        <Route element={<AppShell role="admin" />}>
          <Route path="/admin" element={<AdminHome />} />
          <Route path="/admin/users" element={<AdminUsers />} />
          <Route path="/admin/vetting" element={<AdminVetting />} />
          <Route path="/admin/disputes" element={<AdminDisputes />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
