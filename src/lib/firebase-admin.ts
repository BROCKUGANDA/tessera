import 'dotenv/config';
import { initializeApp, getApps, getApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json';

function buildAdminApp() {
  if (getApps().length) return getApp();
  const projectId = process.env['FIREBASE_PROJECT_ID'] || firebaseConfig.projectId;
  const clientEmail = (process.env['FIREBASE_CLIENT_EMAIL'] || '').trim();
  const privateKey = (process.env['FIREBASE_PRIVATE_KEY'] || '')
    .replace(/\\n/g, '\n')
    .replace(/^"|"$/g, '')
    .trim();

  if (clientEmail && privateKey) {
    return initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
  }
  // Fallback: project id only (verifyIdToken requires credentials at runtime).
  return initializeApp({ projectId });
}

const adminApp = buildAdminApp();

export const adminAuth = getAuth(adminApp);
