import { Route, Routes } from 'react-router-dom';

export function App() {
  return (
    <Routes>
      <Route
        path="/"
        element={
          <main className="page">
            <h1>Videowand HSBI</h1>
          </main>
        }
      />
      <Route
        path="/admin"
        element={
          <main className="page">
            <h1>Verwaltung</h1>
          </main>
        }
      />
    </Routes>
  );
}
