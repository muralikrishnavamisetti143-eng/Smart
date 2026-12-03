import { lazy } from 'react';
import { Archive, Award, Ban, FileCheck2, FileSignature, FolderLock, IdCard, ListChecks, Landmark, ShieldCheck, ShieldQuestion, FileText } from 'lucide-react';
import type { AppModule } from '../types';

const p = <K extends string>(loader: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => loader().then((m) => ({ default: m[name] })));

const ComplianceDashboardPage = p(() => import('./pages/Dashboard'), 'ComplianceDashboardPage');
const DocumentLibraryPage = p(() => import('./pages/Documents'), 'DocumentLibraryPage');
const DocumentDetailPage = p(() => import('./pages/Documents'), 'DocumentDetailPage');
const CredentialRegistryPage = p(() => import('./pages/Credentials'), 'CredentialRegistryPage');
const CredentialWalletPage = p(() => import('./pages/Credentials'), 'CredentialWalletPage');
const VerificationQueuePage = p(() => import('./pages/Credentials'), 'VerificationQueuePage');
const RequirementsPage = p(() => import('./pages/Requirements'), 'RequirementsPage');
const FitnessBlocksPage = p(() => import('./pages/FitnessBlocks'), 'FitnessBlocksPage');
const SignaturesPage = p(() => import('./pages/Signatures'), 'SignaturesPage');
const AuditPacksPage = p(() => import('./pages/AuditPacks'), 'AuditPacksPage');
const RegistersPage = p(() => import('./pages/AuditPacks'), 'RegistersPage');
const IsoPage = p(() => import('./pages/Iso'), 'IsoPage');
const MyDocumentsPage = p(() => import('./pages/Self'), 'MyDocumentsPage');
const MyCredentialsPage = p(() => import('./pages/Self'), 'MyCredentialsPage');
const MySignPage = p(() => import('./pages/Self'), 'MySignPage');

const VIEW = ['compliance.view', 'documents.view'];

/** Module: Document & Compliance Management (spec 12) + ISO & Compliance (overview §31.14). */
export const complianceModule: AppModule = {
  id: 'compliance',
  nav: [
    {
      label: 'My Workspace',
      order: 10,
      items: [
        { label: 'My Documents', path: '/me/documents', icon: FileText, permission: 'self.documents.view' },
        { label: 'My Credentials', path: '/me/credentials', icon: IdCard, permission: 'self.credentials.view' },
        { label: 'Sign & Acknowledge', path: '/me/sign', icon: FileSignature, permission: ['self.policy.acknowledge', 'self.documents.view'] },
      ],
    },
    {
      label: 'Compliance',
      order: 50,
      items: [
        { label: 'Compliance Dashboard', path: '/compliance', icon: ShieldCheck, permission: VIEW, matchPrefix: false },
        { label: 'Documents', path: '/compliance/documents', icon: FolderLock, permission: 'documents.view' },
        { label: 'Credentials', path: '/compliance/credentials', icon: Award, permission: VIEW },
        { label: 'Verification Queue', path: '/compliance/verification-queue', icon: ShieldQuestion, permission: 'documents.verify' },
        { label: 'Requirements', path: '/compliance/requirements', icon: ListChecks, permission: VIEW },
        { label: 'Fitness Blocks', path: '/compliance/fitness-blocks', icon: Ban, permission: VIEW },
        { label: 'E-Sign & Policies', path: '/compliance/signatures', icon: FileCheck2, permission: ['compliance.manage', 'documents.manage'] },
        { label: 'Audit Packs', path: '/compliance/audit-packs', icon: Archive, permission: 'compliance.audit_pack' },
        { label: 'Registers', path: '/compliance/registers', icon: Landmark, permission: VIEW },
        { label: 'ISO & Controls', path: '/compliance/iso', icon: Award, permission: 'compliance.items.manage' },
      ],
    },
  ],
  routes: [
    { path: '/compliance', element: <ComplianceDashboardPage />, permission: VIEW },
    { path: '/compliance/documents', element: <DocumentLibraryPage />, permission: 'documents.view' },
    { path: '/compliance/documents/:id', element: <DocumentDetailPage />, permission: ['documents.view', 'compliance.view', 'self.documents.view'] },
    { path: '/compliance/credentials', element: <CredentialRegistryPage />, permission: VIEW },
    { path: '/compliance/employees/:id/credentials', element: <CredentialWalletPage />, permission: VIEW },
    { path: '/compliance/verification-queue', element: <VerificationQueuePage />, permission: 'documents.verify' },
    { path: '/compliance/requirements', element: <RequirementsPage />, permission: VIEW },
    { path: '/compliance/fitness-blocks', element: <FitnessBlocksPage />, permission: VIEW },
    { path: '/compliance/signatures', element: <SignaturesPage />, permission: ['compliance.manage', 'documents.manage'] },
    { path: '/compliance/campaigns', element: <SignaturesPage />, permission: ['compliance.manage', 'documents.manage'] },
    { path: '/compliance/audit-packs', element: <AuditPacksPage />, permission: 'compliance.audit_pack' },
    { path: '/compliance/registers', element: <RegistersPage />, permission: VIEW },
    { path: '/compliance/iso', element: <IsoPage />, permission: 'compliance.items.manage' },
    { path: '/me/documents', element: <MyDocumentsPage />, permission: 'self.documents.view' },
    { path: '/me/credentials', element: <MyCredentialsPage />, permission: 'self.credentials.view' },
    { path: '/me/sign', element: <MySignPage />, permission: ['self.policy.acknowledge', 'self.documents.view'] },
  ],
};
