const AWSXRay = require('aws-xray-sdk-core');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand } = require('@aws-sdk/lib-dynamodb');

const client = AWSXRay.captureAWSv3Client(new DynamoDBClient({
    maxAttempts: 1,
    requestHandler: {
        requestTimeout: 1000
    }
}));

const docClient = DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true }
});

/**
 * Sleep for the specified number of milliseconds
 * @param {number} ms - The number of milliseconds to sleep
 * @returns {Promise<void>}
 */
const sleep = (ms) => {
    return new Promise(resolve => setTimeout(resolve, ms));
};

exports.getAllItemsHandler = async (event, context) => {
    let response;
    try {
        if (event.httpMethod !== 'GET') {
            throw new Error(`getAllItems only accept GET method, you tried: ${event.httpMethod}`);
        }

        // Check if we should inject latency
        const injectLatency = process.env.INJECT_LATENCY === 'true';
        const latencyAmount = process.env.LATENCY_AMOUNT ? parseInt(process.env.LATENCY_AMOUNT, 10) : 800;
        
        if (injectLatency) {
            console.log(`Injecting ${latencyAmount}ms latency to break threshold`);
            await sleep(latencyAmount);
        }

        const items = await getAllItems();
        response = {
            statusCode: 200,
            headers: {
                'Access-Control-Allow-Origin': '*'
            },
            body: JSON.stringify(items)
        };
    } catch (err) {
        console.error('Error in getAllItemsHandler:', err);
        
        // Explicitly log throttling errors
        if (err.name === 'ProvisionedThroughputExceededException') {
            console.error('DynamoDB Throttling Error detected in getAllItemsHandler');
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

const getAllItems = async () => {
    try {
        const response = await docClient.send(new ScanCommand({
            TableName: process.env.SAMPLE_TABLE
        }));
        return response;
    } catch (err) {
        console.error('Error in getAllItems:', err);
        
        if (err.name === 'ProvisionedThroughputExceededException') {
            console.error('DynamoDB Throttling Error detected in getAllItems');
        }
        
        throw err;
    }
};
