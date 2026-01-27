const AWSXRay = require('aws-xray-sdk-core');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand } = require('@aws-sdk/lib-dynamodb');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');

const dynamoClient = AWSXRay.captureAWSv3Client(new DynamoDBClient({
  maxAttempts: 1,
  requestHandler: {
    requestTimeout: 1000
  }
}));

const docClient = DynamoDBDocumentClient.from(dynamoClient, {
  marshallOptions: { removeUndefinedValues: true }
});

const s3 = AWSXRay.captureAWSv3Client(new S3Client({
  maxAttempts: 1,
  requestHandler: {
    requestTimeout: 1000
  }
}));

/**
 * Generate a random ID that is guaranteed to be different from the original
 * @param {string} originalId - The original ID to avoid
 * @returns {string} A new random ID
 */
const generateRandomWrongId = (originalId) => {
  // Generate a random string that's different from the original ID
  const randomId = 'wrong-' + Math.random().toString(36).substring(2, 10);
  return randomId === originalId ? generateRandomWrongId(originalId) : randomId;
};

/**
 * Determine if we should inject a wrong ID based on probability
 * @param {number} probability - Probability from 0-100
 * @returns {boolean} Whether to inject a wrong ID
 */
const shouldInjectWrongId = (probability) => {
  return Math.random() * 100 < probability;
};

exports.getByIdHandler = async (event, context) => {
  let response, id;
  try {
    if (event.httpMethod !== 'GET') {
      throw new Error(`getById only accept GET method, you tried: ${event.httpMethod}`);
    }

    // Get the original ID from the path parameters
    id = event.pathParameters.id;
    
    // Check if we should inject a wrong ID
    const injectWrongIds = process.env.INJECT_WRONG_IDS === 'true';
    const wrongIdProbability = process.env.WRONG_ID_PROBABILITY ? 
      parseInt(process.env.WRONG_ID_PROBABILITY, 10) : 50;
    
    if (injectWrongIds && shouldInjectWrongId(wrongIdProbability)) {
      const originalId = id;
      id = generateRandomWrongId(originalId);
      console.log(`Injecting wrong ID: Original=${originalId}, Wrong=${id}`);
    }

    // Add artificial latency if enabled
    if (process.env.INJECT_LATENCY === 'true') {
      const latencyAmount = parseInt(process.env.LATENCY_AMOUNT || '800', 10);
      console.log(`Injecting ${latencyAmount}ms latency`);
      await new Promise(resolve => setTimeout(resolve, latencyAmount));
    }

    const item = await getItemById(id);

    // If the item doesn't exist, throw an error
    if (!item.Item) {
      throw new Error(`Item with ID ${id} not found`);
    }

    // Try to get the content from S3 if s3Key exists
    let content = null;
    if (item.Item.s3Key) {
      try {
        console.log(`Retrieving content from S3: ${process.env.CONTENT_BUCKET}/${item.Item.s3Key}`);
        const s3Response = await s3.send(new GetObjectCommand({
          Bucket: process.env.CONTENT_BUCKET,
          Key: item.Item.s3Key
        }));
        
        if (s3Response.Body) {
          content = JSON.parse(await s3Response.Body.transformToString());
          console.log('Successfully retrieved content from S3');
        }
      } catch (s3Error) {
        console.error('Error retrieving from S3:', s3Error);
        
        if (s3Error.name === 'AccessDenied' || s3Error.name === 'AccessControlListNotSupported') {
          console.error('S3 Access Error detected. Populating error if configured');
          
          if (process.env.POPULATE_ACCESS_ERROR === 'true') {
            throw s3Error;
          }
        }
        
        console.log('Continuing with just the DynamoDB data');
      }
    }

    // Combine the DynamoDB item with the S3 content if available
    const result = {
      ...item.Item,
      content: content || { message: 'Content not available' }
    };

    response = {
      statusCode: 200,
      headers: {
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify(result)
    };
  } catch (err) {
    console.error('Error in getByIdHandler:', err);
    
    // Explicitly log specific errors
    if (err.name === 'ProvisionedThroughputExceededException') {
      console.error('DynamoDB Throttling Error detected in getByIdHandler');
    } else if (err.name && err.name.startsWith('Access')) {
      console.error('S3 Access Error detected in getByIdHandler:', err.name);
    }
    
    response = {
      statusCode: 500,
      headers: {
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify({
        message: err.message || 'Internal server error',
        errorType: err.name || 'Error',
        stackTrace: err.stack || ''
      })
    };
  }
  return response;
};

const getItemById = async (id) => {
  try {
    const response = await docClient.send(new GetCommand({
      TableName: process.env.SAMPLE_TABLE,
      Key: { id: id }
    }));
    return response;
  } catch (err) {
    console.error('Error in getItemById:', err);
    
    if (err.name === 'ProvisionedThroughputExceededException') {
      console.error('DynamoDB Throttling Error detected in getItemById');
    }
    
    throw err;
  }
};
