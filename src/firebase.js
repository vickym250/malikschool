// firebase.js
import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getAuth } from "firebase/auth"; // 👈 Ye missing tha

const firebaseConfig = {
  apiKey: "AIzaSyALGI35dQRfAHvhODQ3SrORyOHS8Ri4dmE",
  authDomain: "malikschool-b4472.firebaseapp.com",
  projectId: "malikschool-b4472",
  storageBucket: "malikschool-b4472.firebasestorage.app",
  messagingSenderId: "74841162896",
  appId: "1:74841162896:web:116e33e06c39fb2b264415",
  measurementId: "G-X8Y9KME4W2"
};
const app = initializeApp(firebaseConfig);

// 👇 Teeno cheezein export karni zaroori hain
export const db = getFirestore(app);
export const storage = getStorage(app);
export const auth = getAuth(app); // 👈 Isko add kiya