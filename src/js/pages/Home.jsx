// ======================================================================
// IMPORTS
// ======================================================================

import PageLanding from 'js/components/PageLanding/PageLanding';
import PageLogin from 'js/components/PageLogin/PageLogin';
import { getEnvironment } from 'js/utils';

const envData = getEnvironment();

// ======================================================================
// COMPONENT
// ======================================================================

const Home = () => {
  return envData.isElectron ? <PageLanding /> : <PageLogin />;
};

// ======================================================================
// EXPORT
// ======================================================================

export default Home;
