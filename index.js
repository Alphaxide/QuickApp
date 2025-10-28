// ============================================
// 1. ENVIRONMENT SETUP (.env file)
// ============================================
/*
QB_CLIENT_ID=your_client_id_here
QB_CLIENT_SECRET=your_client_secret_here
QB_REDIRECT_URI=http://localhost:3000/callback
QB_ENVIRONMENT=sandbox
PORT=3000
*/

// ============================================
// 2. DEPENDENCIES
// ============================================
// npm install express intuit-oauth dotenv axios

const express = require('express');
const OAuthClient = require('intuit-oauth');
const dotenv = require('dotenv');
const axios = require('axios');

dotenv.config();

const app = express();
app.use(express.json());

// ============================================
// 3. OAUTH CLIENT SETUP
// ============================================
const oauthClient = new OAuthClient({
  clientId: process.env.QB_CLIENT_ID,
  clientSecret: process.env.QB_CLIENT_SECRET,
  environment: process.env.QB_ENVIRONMENT || 'sandbox',
  redirectUri: process.env.QB_REDIRECT_URI
});

// Store tokens in memory (use database in production)
const companyTokens = new Map();

// ============================================
// 4. OAUTH FLOW - AUTHORIZATION
// ============================================

// Step 1: Initiate OAuth flow
app.get('/auth', (req, res) => {
  const authUri = oauthClient.authorizeUri({
    scope: [OAuthClient.scopes.Accounting, OAuthClient.scopes.OpenId],
    state: 'testState' // Use random state in production
  });
  res.redirect(authUri);
});

// Step 2: Handle callback and exchange code for tokens
app.get('/callback', async (req, res) => {
  try {
    const parseRedirect = req.url;
    
    // Exchange authorization code for tokens
    const authResponse = await oauthClient.createToken(parseRedirect);
    const token = authResponse.getJson();
    
    const realmId = oauthClient.getToken().realmId;
    
    // Store tokens for this company
    companyTokens.set(realmId, {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: Date.now() + (token.expires_in * 1000),
      realmId: realmId
    });
    
    res.send(`
      <h1>Authorization Successful!</h1>
      <p>Company ID (Realm ID): ${realmId}</p>
      <p>Access token will expire in ${token.expires_in} seconds</p>
      <a href="/companies">View Connected Companies</a>
    `);
  } catch (error) {
    console.error('OAuth callback error:', error);
    res.status(500).send('Authorization failed');
  }
});

// ============================================
// 5. TOKEN REFRESH LOGIC
// ============================================

async function getValidToken(realmId) {
  const tokenData = companyTokens.get(realmId);
  
  if (!tokenData) {
    throw new Error('Company not connected. Please authorize first.');
  }
  
  // Check if token is expired or about to expire (5 min buffer)
  if (Date.now() >= tokenData.expiresAt - 300000) {
    console.log('Token expired, refreshing...');
    
    oauthClient.setToken({
      access_token: tokenData.accessToken,
      refresh_token: tokenData.refreshToken,
      realmId: realmId
    });
    
    const authResponse = await oauthClient.refresh();
    const newToken = authResponse.getJson();
    
    // Update stored tokens
    companyTokens.set(realmId, {
      accessToken: newToken.access_token,
      refreshToken: newToken.refresh_token,
      expiresAt: Date.now() + (newToken.expires_in * 1000),
      realmId: realmId
    });
    
    return newToken.access_token;
  }
  
  return tokenData.accessToken;
}

// ============================================
// 6. API INTEGRATION HELPERS
// ============================================

const QB_API_BASE = process.env.QB_ENVIRONMENT === 'sandbox' 
  ? 'https://sandbox-quickbooks.api.intuit.com'
  : 'https://quickbooks.api.intuit.com';

// Generic API call function
async function makeQBRequest(realmId, endpoint, method = 'GET', data = null) {
  try {
    const accessToken = await getValidToken(realmId);
    
    const config = {
      method: method,
      url: `${QB_API_BASE}/v3/company/${realmId}/${endpoint}`,
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json',
        'Content-Type': 'application/json'
      }
    };
    
    if (data) {
      config.data = data;
    }
    
    const response = await axios(config);
    return response.data;
  } catch (error) {
    console.error('QuickBooks API Error:', error.response?.data || error.message);
    throw error;
  }
}

// Query helper (for SQL-like queries)
async function queryQB(realmId, query) {
  const encodedQuery = encodeURIComponent(query);
  return await makeQBRequest(realmId, `query?query=${encodedQuery}`);
}

// ============================================
// 7. SPECIFIC API INTEGRATION EXAMPLES
// ============================================

// Get Company Info
app.get('/api/company/:realmId/info', async (req, res) => {
  try {
    const { realmId } = req.params;
    const data = await makeQBRequest(realmId, 'companyinfo/' + realmId);
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get All Customers
app.get('/api/company/:realmId/customers', async (req, res) => {
  try {
    const { realmId } = req.params;
    const data = await queryQB(realmId, "SELECT * FROM Customer");
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get Profit & Loss Report
app.get('/api/company/:realmId/reports/profitandloss', async (req, res) => {
  try {
    const { realmId } = req.params;
    const { start_date, end_date } = req.query;
    
    let endpoint = 'reports/ProfitAndLoss';
    if (start_date && end_date) {
      endpoint += `?start_date=${start_date}&end_date=${end_date}`;
    }
    
    const data = await makeQBRequest(realmId, endpoint);
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get Balance Sheet
app.get('/api/company/:realmId/reports/balancesheet', async (req, res) => {
  try {
    const { realmId } = req.params;
    const { date } = req.query;
    
    let endpoint = 'reports/BalanceSheet';
    if (date) {
      endpoint += `?date=${date}`;
    }
    
    const data = await makeQBRequest(realmId, endpoint);
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get All Invoices
app.get('/api/company/:realmId/invoices', async (req, res) => {
  try {
    const { realmId } = req.params;
    const data = await queryQB(realmId, "SELECT * FROM Invoice");
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get Expenses
app.get('/api/company/:realmId/expenses', async (req, res) => {
  try {
    const { realmId } = req.params;
    const data = await queryQB(realmId, "SELECT * FROM Purchase WHERE PaymentType = 'Cash'");
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Create Invoice Example
app.post('/api/company/:realmId/invoices', async (req, res) => {
  try {
    const { realmId } = req.params;
    const invoiceData = {
      Line: [{
        Amount: 100.00,
        DetailType: "SalesItemLineDetail",
        SalesItemLineDetail: {
          ItemRef: {
            value: "1",
            name: "Services"
          }
        }
      }],
      CustomerRef: {
        value: "1"
      }
    };
    
    const data = await makeQBRequest(realmId, 'invoice', 'POST', invoiceData);
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// 8. MULTI-COMPANY CONSOLIDATION ENDPOINT
// ============================================

app.get('/api/consolidated/profitandloss', async (req, res) => {
  try {
    const { start_date, end_date } = req.query;
    const consolidatedData = {
      companies: [],
      totals: {
        revenue: 0,
        expenses: 0,
        netIncome: 0
      }
    };
    
    // Fetch P&L for each connected company
    for (const [realmId, tokenData] of companyTokens) {
      try {
        let endpoint = 'reports/ProfitAndLoss';
        if (start_date && end_date) {
          endpoint += `?start_date=${start_date}&end_date=${end_date}`;
        }
        
        const plData = await makeQBRequest(realmId, endpoint);
        
        // Parse and extract key numbers
        const companyInfo = await makeQBRequest(realmId, 'companyinfo/' + realmId);
        
        consolidatedData.companies.push({
          realmId: realmId,
          companyName: companyInfo.CompanyInfo.CompanyName,
          data: plData
        });
        
        // Add to totals (you'll need to parse the report structure)
        // This is simplified - actual parsing depends on QB report structure
        
      } catch (error) {
        console.error(`Error fetching data for company ${realmId}:`, error.message);
      }
    }
    
    res.json(consolidatedData);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// 9. UTILITY ENDPOINTS
// ============================================

// List all connected companies
app.get('/companies', (req, res) => {
  const companies = Array.from(companyTokens.entries()).map(([realmId, data]) => ({
    realmId,
    connected: true,
    tokenExpiry: new Date(data.expiresAt).toISOString()
  }));
  
  res.json({ companies });
});

// Disconnect a company
app.delete('/api/company/:realmId/disconnect', (req, res) => {
  const { realmId } = req.params;
  if (companyTokens.delete(realmId)) {
    res.json({ message: 'Company disconnected successfully' });
  } else {
    res.status(404).json({ error: 'Company not found' });
  }
});

// ============================================
// 10. START SERVER
// ============================================

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`Initiate OAuth flow: http://localhost:${PORT}/auth`);
});