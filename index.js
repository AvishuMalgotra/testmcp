#!/usr/bin/env node

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import sql from 'mssql';
import dotenv from 'dotenv';

// Load environment variables
dotenv.config();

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
    encrypt: process.env.DB_ENCRYPT === 'true', // for Azure
    trustServerCertificate: process.env.DB_TRUST_CERT === 'true' // for local dev
  }
};

// Create MCP server instance
const server = new Server(
  {
    name: 'mcp-sql-server',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Connection pool
let pool = null;

// Initialize database connection
async function initializeDatabase() {
  try {
    pool = await sql.connect(sqlConfig);
    console.error('Database connected successfully');
    return true;
  } catch (err) {
    console.error('Database connection failed:', err);
    return false;
  }
}

// Tool definitions
const tools = [
  {
    name: 'execute_query',
    description: 'Execute a SQL query on the database. Use this for SELECT queries to retrieve data.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'The SQL query to execute (SELECT statements only for safety)',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'execute_safe_write',
    description: 'Execute a safe write operation (INSERT, UPDATE, DELETE) on the database. Requires explicit confirmation.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'The SQL query to execute (INSERT, UPDATE, or DELETE)',
        },
        confirm: {
          type: 'boolean',
          description: 'Confirmation flag to execute write operations',
        },
      },
      required: ['query', 'confirm'],
    },
  },
  {
    name: 'get_schema',
    description: 'Get the database schema information including tables and columns',
    inputSchema: {
      type: 'object',
      properties: {
        table_name: {
          type: 'string',
          description: 'Optional: specific table name to get schema for. If not provided, returns all tables.',
        },
      },
    },
  },
  {
    name: 'test_connection',
    description: 'Test the database connection',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

// Handle list tools request
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools };
});

// Handle tool execution
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    if (!pool && name !== 'test_connection') {
      const connected = await initializeDatabase();
      if (!connected) {
        return {
          content: [
            {
              type: 'text',
              text: 'Database connection failed. Please check your configuration.',
            },
          ],
        };
      }
    }

    switch (name) {
      case 'execute_query': {
        const { query } = args;
        
        // Basic safety check - only allow SELECT queries
        const normalizedQuery = query.trim().toUpperCase();
        if (!normalizedQuery.startsWith('SELECT') && 
            !normalizedQuery.startsWith('WITH') &&
            !normalizedQuery.startsWith('SHOW')) {
          return {
            content: [
              {
                type: 'text',
                text: 'Error: Only SELECT queries are allowed with execute_query. Use execute_safe_write for modifications.',
              },
            ],
          };
        }

        const result = await pool.request().query(query);
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                rowCount: result.recordset.length,
                data: result.recordset,
              }, null, 2),
            },
          ],
        };
      }

      case 'execute_safe_write': {
        const { query, confirm } = args;
        
        if (!confirm) {
          return {
            content: [
              {
                type: 'text',
                text: 'Error: Write operations require explicit confirmation (confirm: true)',
              },
            ],
          };
        }

        const normalizedQuery = query.trim().toUpperCase();
        if (!normalizedQuery.startsWith('INSERT') && 
            !normalizedQuery.startsWith('UPDATE') && 
            !normalizedQuery.startsWith('DELETE')) {
          return {
            content: [
              {
                type: 'text',
                text: 'Error: Only INSERT, UPDATE, or DELETE queries are allowed with execute_safe_write.',
              },
            ],
          };
        }

        const result = await pool.request().query(query);
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                rowsAffected: result.rowsAffected[0],
                message: `Successfully executed write operation. Rows affected: ${result.rowsAffected[0]}`,
              }, null, 2),
            },
          ],
        };
      }

      case 'get_schema': {
        const { table_name } = args;
        
        let schemaQuery;
        if (table_name) {
          schemaQuery = `
            SELECT 
              c.TABLE_NAME,
              c.COLUMN_NAME,
              c.DATA_TYPE,
              c.CHARACTER_MAXIMUM_LENGTH,
              c.IS_NULLABLE,
              c.COLUMN_DEFAULT
            FROM INFORMATION_SCHEMA.COLUMNS c
            WHERE c.TABLE_NAME = '${table_name}'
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

        const result = await pool.request().query(schemaQuery);
        
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                schema: result.recordset,
              }, null, 2),
            },
          ],
        };
      }

      case 'test_connection': {
        try {
          if (!pool) {
            const connected = await initializeDatabase();
            if (!connected) {
              return {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      success: false,
                      message: 'Failed to connect to database',
                    }),
                  },
                ],
              };
            }
          }
          
          // Test with a simple query
          await pool.request().query('SELECT 1 as test');
          
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  success: true,
                  message: 'Database connection successful',
                  database: sqlConfig.database,
                  server: sqlConfig.server,
                }),
              },
            ],
          };
        } catch (err) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  success: false,
                  message: `Connection test failed: ${err.message}`,
                }),
              },
            ],
          };
        }
      }

      default:
        return {
          content: [
            {
              type: 'text',
              text: `Unknown tool: ${name}`,
            },
          ],
        };
    }
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: false,
            error: error.message,
            stack: error.stack,
          }, null, 2),
        },
      ],
    };
  }
});

// Start the server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('MCP SQL Server running on stdio');
}

main().catch((error) => {
  console.error('Server error:', error);
  process.exit(1);
});