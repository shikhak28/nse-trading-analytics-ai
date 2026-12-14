import { NavLink } from 'react-router-dom';

function Sidebar() {
  return (
    <div className="sidebar">
      <div className="logo">TradeX</div>
      <div className="nav-links">
        {[
          { to: '/', label: 'Dashboard' },
          { to: '/market', label: 'Market' },
          { to: '/trading', label: 'Trading' },
          { to: '/agent', label: 'AI Agent' },
          { to: '/history', label: 'History' },
          { to: '/predictions', label: 'Predictions' },
          { to: '/morning-picks', label: 'Morning Picks' },
          { to: '/news-report', label: 'News Report' },
          { to: '/top-picks', label: 'Top 5 History' },
          { to: '/big-movers', label: 'Big Movers' },
          { to: '/upper-circuit', label: 'Upper Circuit' },
          { to: '/success-rate', label: 'Success Rate' },
          { to: '/price-groups', label: 'Price Groups' },
          { to: '/trends', label: 'Trend Stocks' },
          { to: '/results', label: 'Upcoming Results' },
          { to: '/results-reader', label: 'Results Reader' },
          { to: '/verification', label: 'Verification' },
          { to: '/accuracy', label: 'Accuracy' },
          { to: '/model-health', label: 'Model Health' },
        ].map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) =>
              `nav-item${isActive ? ' active' : ''}`
            }
          >
            {item.label}
          </NavLink>
        ))}
      </div>
    </div>
  );
}

export default Sidebar;
