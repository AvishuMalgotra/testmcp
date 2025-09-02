import express from 'express';
import sql from 'mssql';
import dotenv from 'dotenv';

// Load environment variables
dotenv.config();

const app = express();
app.use(express.json());

// SQL Server configuration
const sqlConfig = {
  user: process.env.DB_USER || '',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_DATABASE || '',
  server: process.env.DB_SERVER || 'localhost',
  port: parseInt(process.env.DB_PORT || '1433'),
  pool: {
    max: 10,
    min: 0,
    idleTimeoutMillis: 30000
  },
  options: {
    encrypt: process.env.DB_ENCRYPT === 'true',
    trustServerCertificate: process.env.DB_TRUST_CERT === 'true'
  }
};

let pool = null;

// Initialize database connection
async function initializeDatabase() {
  try {
    if (!pool) {
      pool = await sql.connect(sqlConfig);
      console.log('Database connected successfully');
    }
    return true;
  } catch (err) {
    console.error('Database connection failed:', err);
    return false;
  }
}

// Middleware to ensure database connection
app.use(async (req, res, next) => {
  if (!pool) {
    const connected = await initializeDatabase();
    if (!connected) {
      return res.status(500).json({
        success: false,
        error: 'Database connection failed'
      });
    }
  }
  next();
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'healthy', service: 'mcp-sql-server' });
});

// Test connection endpoint
app.get('/api/test-connection', async (req, res) => {
  try {
    await pool.request().query('SELECT 1 as test');
    res.json({
      success: true,
      message: 'Database connection successful',
      database: sqlConfig.database,
      server: sqlConfig.server
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Execute query endpoint
app.post('/api/execute-query', async (req, res) => {
  try {
    const { query } = req.body;
    
    if (!query) {
      return res.status(400).json({
        success: false,
        error: 'Query is required'
      });
    }

    // Basic safety check - only allow SELECT queries
    const normalizedQuery = query.trim().toUpperCase();
    if (!normalizedQuery.startsWith('SELECT') && 
        !normalizedQuery.startsWith('WITH') &&
        !normalizedQuery.startsWith('SHOW')) {
      return res.status(400).json({
        success: false,
        error: 'Only SELECT queries are allowed. Use /api/execute-write for modifications.'
      });
    }

    const result = await pool.request().query(query);
    
    res.json({
      success: true,
      rowCount: result.recordset.length,
      data: result.recordset
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Execute write operation endpoint
app.post('/api/execute-write', async (req, res) => {
  try {
    const { query, confirm } = req.body;
    
    if (!query) {
      return res.status(400).json({
        success: false,
        error: 'Query is required'
      });
    }

    if (!confirm) {
      return res.status(400).json({
        success: false,
        error: 'Write operations require explicit confirmation (confirm: true)'
      });
    }

    const normalizedQuery = query.trim().toUpperCase();
    if (!normalizedQuery.startsWith('INSERT') && 
        !normalizedQuery.startsWith('UPDATE') && 
        !normalizedQuery.startsWith('DELETE')) {
      return res.status(400).json({
        success: false,
        error: 'Only INSERT, UPDATE, or DELETE queries are allowed'
      });
    }

    const result = await pool.request().query(query);
    
    res.json({
      success: true,
      rowsAffected: result.rowsAffected[0],
      message: `Successfully executed write operation. Rows affected: ${result.rowsAffected[0]}`
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Get schema endpoint
app.get('/api/schema/:tableName?', async (req, res) => {
  try {
    const { tableName } = req.params;
    
    let schemaQuery;
    if (tableName) {
      schemaQuery = `
        SELECT 
          c.TABLE_NAME,
          c.COLUMN_NAME,
          c.DATA_TYPE,
          c.CHARACTER_MAXIMUM_LENGTH,
          c.IS_NULLABLE,
          c.COLUMN_DEFAULT
        FROM INFORMATION_SCHEMA.COLUMNS c
        WHERE c.TABLE_NAME = @tableName
        ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION
      `;
    } else {
      schemaQuery = `
        SELECT 
          t.TABLE_NAME,
          t.TABLE_TYPE,
          (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS c WHERE c.TABLE_NAME = t.TABLE_NAME) as COLUMN_COUNT
        FROM INFORMATION_SCHEMA.TABLES t
        WHERE t.TABLE_TYPE = 'BASE TABLE'
        ORDER BY t.TABLE_NAME
      `;
    }

    const request = pool.request();
    if (tableName) {
      request.input('tableName', sql.VarChar, tableName);
    }
    
    const result = await request.query(schemaQuery);
    
    res.json({
      success: true,
      schema: result.recordset
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Natural language query endpoint (for Copilot Studio)
app.post('/api/nl-query', async (req, res) => {
  try {
    const { question, context } = req.body;
    
    if (!question) {
      return res.status(400).json({
        success: false,
        error: 'Question is required'
      });
    }

    // This endpoint would be enhanced with AI to convert natural language to SQL
    // For now, it returns a message indicating manual SQL conversion is needed
    res.json({
      success: true,
      message: 'Natural language processing endpoint. Integrate with Azure OpenAI or similar service to convert natural language to SQL.',
      question: question,
      context: context,
      hint: 'Use /api/execute-query with a proper SQL query'
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// OpenAPI/Swagger documentation endpoint
app.get('/api/openapi', (req, res) => {
  const openApiDoc = {
    openapi: '3.0.0',
    info: {
      title: 'MCP SQL Server API',
      version: '1.0.0',
      description: 'API for executing SQL queries through MCP'
    },
    servers: [
      {
        url: process.env.API_URL || 'https://your-app.azurewebsites.net',
        description: 'Production server'
      }
    ],
    paths: {
      '/api/execute-query': {
        post: {
          summary: 'Execute a SELECT query',
          operationId: 'executeQuery',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    query: {
                      type: 'string',
                      description: 'SQL SELECT query to execute'
                    }
                  },
                  required: ['query']
                }
              }
            }
          },
          responses: {
            '200': {
              description: 'Query executed successfully',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      success: { type: 'boolean' },
                      rowCount: { type: 'integer' },
                      data: { type: 'array', items: { type: 'object' } }
                    }
                  }
                }
              }
            }
          }
        }
      },
      '/api/schema': {
        get: {
          summary: 'Get database schema',
          operationId: 'getSchema',
          responses: {
            '200': {
              description: 'Schema retrieved successfully',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      success: { type: 'boolean' },
                      schema: { type: 'array', items: { type: 'object' } }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  };
  
  res.json(openApiDoc);
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`HTTP server running on port ${PORT}`);
  initializeDatabase();
});